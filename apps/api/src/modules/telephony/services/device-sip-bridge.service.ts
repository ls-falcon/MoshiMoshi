import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../../prisma/prisma.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';
import { ActiveCallService } from './active-call.service';
import { TelnyxWebRtcService } from './telnyx-webrtc.service';

/**
 * Spec 014 (backend-dialled device leg, Option B): the caller is bridged onto a
 * leg the backend places itself against the user's registered WebRTC identity.
 *
 * ## Why the backend dials
 *
 * The reference Telnyx WebRTC app receives a call as a plain inbound INVITE. The
 * backend reproduces that: answering an offer no longer depends on the device
 * reporting a leg id (the root cause of two failed attempts — a stale SDK
 * object id once, a self-looped call another time). Instead:
 *
 *   1. the artifact the backend always owned — the audit log row of the user's
 *      latest unexpired credential issuance (Spec 003 RF-8) — is resolved to a
 *      `gencred` user name via `GET /v2/telephony_credentials/{id}`;
 *   2. the backend places a Call Control dial to `sip:<gencred>@sip.telnyx.com`,
 *      which Telnyx delivers as an inbound call to the registered device;
 *   3. the device accepts it programmatically: the user's Responder tap was the
 *      consent, and the SDK invite is answered without any further user action;
 *   4. the dial's `call.answered` webhook identifies the existing leg, and the
 *      caller is bridged onto it — both legs exist, which is the only thing the
 *      bridge action accepts.
 *
 * The device-side id the user reports is no longer part of the contract: the
 * backend learns the dial's `call_control_id` from the dial response itself.
 *
 * ## Webhook correlation is process state
 *
 * The dial response and the answered webhook arrive on different requests. The
 * correlation map below is the only place they meet, exactly like
 * `AnswerOfferRegistry` tracks offer state. It is intentionally in memory: the
 * entire bridge must complete inside one offer window, and a restart mid-window
 * loses the caller's screened call the same way the offer registry does.
 */

/** Upper bound between the dial and the device's answer webhook. */
const DEVICE_ANSWER_TIMEOUT_MS = 10_000;

const DEVICE_SIP_DOMAIN = 'sip.telnyx.com';

/** The Call Control application whose webhook receives the dialled leg's events. */
export const TELNYX_CALL_CONTROL_APP_ENV = 'TELNYX_CALL_CONTROL_APP_ID';

export type DeviceBridgeFailureReason =
  | 'no_registered_leg'
  | 'dial_failed'
  | 'device_unanswered'
  | 'telnyx_rejected'
  | 'caller_hangup';

export interface DeviceBridgeResult {
  bridged: boolean;
  reason?: DeviceBridgeFailureReason;
}

interface DeviceLegEntry {
  callerLegId: string;
  answered: ((wasAnswered: boolean) => void) | null;
  hangupHandled: boolean;
  /** Set once the carrier confirms the leg connected. */
  answeredAt: number | null;
  /** The leg ended before it ever connected: the caller is still on the line. */
  endedWhileRinging: boolean;
  /** The caller gave up while the device was ringing. */
  callerGone: boolean;
  /** The answer watchdog, cleared the moment the wait is settled. */
  deadline: ReturnType<typeof setTimeout> | null;
}

@Injectable()
export class DeviceSipBridgeService {
  private readonly logger = new Logger(DeviceSipBridgeService.name);

  private readonly deviceLegs = new Map<string, DeviceLegEntry>();
  private dialInProgress = false;
  private lastDialAt = 0;

  isDialInProgress(): boolean {
    return this.dialInProgress;
  }

  wasRecentlyDialing(): boolean {
    return Date.now() - this.lastDialAt < 10_000;
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly telnyxWebRtc: TelnyxWebRtcService,
    private readonly callControl: TelnyxCallControlService,
    private readonly config: ConfigService,
    private readonly activeCall: ActiveCallService,
  ) {}

  /**
   * Dials the user's registered identity and bridges the caller onto the dialled
   * leg once it answers. Resolves only when the bridge was accepted by Telnyx.
   *
   * `answerTimeoutMs` exists because two callers wait for the same dial for
   * different reasons: an answered offer has already spent its 20-second decision
   * window, while a direct-ring call is entitled to the 30 seconds Spec 017 RF-8
   * gives the device to ring.
   */
  async bridgeCallerToUserDevice(
    callerLegId: string,
    userId: number,
    options: { answerTimeoutMs?: number } = {},
  ): Promise<DeviceBridgeResult> {
    const answerTimeoutMs = options.answerTimeoutMs ?? DEVICE_ANSWER_TIMEOUT_MS;
    this.dialInProgress = true;
    this.lastDialAt = Date.now();
    try {
      const sipUsername = await this.latestSipUsername(userId);
      if (!sipUsername) {
        return { bridged: false, reason: 'no_registered_leg' };
      }

      const connectionId = this.callControlAppId();
      if (!connectionId) {
        this.logger.error(`Telnyx device dial for user ${userId}: no Call Control app id configured.`);
        return { bridged: false, reason: 'dial_failed' };
      }

      const fromNumber = await this.usersVirtualNumber(userId);
      const deviceLegId = await this.callControl.dialSipEndpoint(
        connectionId,
        `sip:${sipUsername}@${DEVICE_SIP_DOMAIN}`,
        fromNumber,
      );
      if (!deviceLegId) {
        return { bridged: false, reason: 'dial_failed' };
      }

      const entry: DeviceLegEntry = {
        callerLegId,
        answered: null,
        hangupHandled: false,
        answeredAt: null,
        endedWhileRinging: false,
        callerGone: false,
        deadline: null,
      };

      const answered = new Promise<boolean>((resolve) => {
        entry.answered = resolve;
      });
      this.deviceLegs.set(deviceLegId, entry);

      const deadline = new Promise<boolean>((resolve) => {
        entry.deadline = setTimeout(() => resolve(false), answerTimeoutMs);
        entry.deadline.unref?.();
      });

      const wasAnswered = await Promise.race([answered, deadline]);
      this.clearDeadline(entry);
      if (!wasAnswered) {
        // The entry must not outlive the wait: a stale id would make the webhook
        // controller treat a later, unrelated leg as ours.
        this.deviceLegs.delete(deviceLegId);

        if (entry.callerGone) {
          // The caller gave up first, so there is nobody left to hand anywhere.
          this.logger.log(
            `The caller for ${callerLegId} hung up while the device leg ${deviceLegId} was ringing.`,
          );
          return { bridged: false, reason: 'caller_hangup' };
        }

        if (!entry.endedWhileRinging) {
          // Spec 017 RF-8: the caller is going to the mailbox, so the phone must
          // stop ringing instead of ringing for a call that no longer exists.
          await this.callControl.hangupCall(deviceLegId).catch(() => undefined);
          this.logger.warn(
            `The device leg for ${callerLegId} (dialled ${deviceLegId}) was never answered.`,
          );
        } else {
          // The leg ended on its own while still ringing. It is already gone, so
          // there is nothing to hang up, and the caller stays on the line for the
          // mailbox instead of being dropped with it.
          this.logger.warn(
            `Device leg ${deviceLegId} ended before answering; caller ${callerLegId} goes to the mailbox.`,
          );
        }
        return { bridged: false, reason: 'device_unanswered' };
      }

      const bridged = await this.callControl.bridgeCall(deviceLegId, callerLegId);
      if (!bridged) {
        // The user answered but the bridge was refused, so the device leg is
        // connected to nothing. Release it; the caller path handles the rest.
        await this.callControl.hangupCall(deviceLegId).catch(() => undefined);
        return { bridged: false, reason: 'telnyx_rejected' };
      }

      this.logger.log(`Bridged caller ${callerLegId} onto the device leg ${deviceLegId}.`);
      return { bridged: true };
    } finally {
      this.dialInProgress = false;
    }
  }

  /**
   * Feeds the dialled leg's `call.answered` webhook in. Reports whether the leg
   * belongs to this service, so the webhook controller can skip the generic
   * ingestion (a dialled leg has no `Call` row).
   */
  async notifyDeviceLegAnswered(deviceLegId: string): Promise<boolean> {
    const entry = this.deviceLegs.get(deviceLegId);
    if (!entry) {
      return false;
    }

    entry.answeredAt = Date.now();
    entry.answered?.(true);
    entry.answered = null;
    this.clearDeadline(entry);
    return true;
  }

  /**
   * Feeds the dialled leg's `call.hangup` webhook in: when the device drops, the
   * caller's leg is ended too — the bridge does not keep it alive on its own.
   * Reports whether the leg belongs to this service.
   *
   * A leg that ends before it ever answered is the exception: the caller is still
   * on the line, so it is left for the mailbox instead of being hung up with the
   * device. The pending answer wait is always settled here, because leaving it
   * open would fire the watchdog later and hand an already-gone caller to the
   * mailbox — the phantom voicemail this guards against.
   */
  async notifyDeviceLegHangup(deviceLegId: string): Promise<boolean> {
    const entry = this.deviceLegs.get(deviceLegId);
    if (!entry) {
      return false;
    }

    if (!entry.hangupHandled) {
      entry.hangupHandled = true;
      this.clearDeadline(entry);

      const neverAnswered = entry.answeredAt === null;
      entry.endedWhileRinging = neverAnswered;
      entry.answered?.(false);
      entry.answered = null;

      if (neverAnswered) {
        this.logger.log(
          `Device leg ${deviceLegId} hung up before answering; caller ${entry.callerLegId} is left to the mailbox.`,
        );
      } else {
        // Spec 008 RF-12: the device leg hanging up is the user ending the call,
        // unless the caller already did. `finalizeUserHangup` only writes on an
        // ANSWERED row, so a call the user never took is left to its own verdict.
        await this.activeCall.finalizeUserHangup(entry.callerLegId).catch(() => undefined);
        await this.callControl.hangupCall(entry.callerLegId);
        this.logger.log(`Device leg ${deviceLegId} hung up; ended caller leg ${entry.callerLegId}.`);
      }
    }

    this.deviceLegs.delete(deviceLegId);
    return true;
  }

  /** True when the id is (still) a dialled device leg this service owns. */
  ownsDeviceLeg(deviceLegId: string): boolean {
    return this.deviceLegs.has(deviceLegId);
  }

  /** The caller a ringing device leg belongs to, or null when it is not ours. */
  findRingingCall(deviceLegId: string): { callerLegId: string } | null {
    const entry = this.deviceLegs.get(deviceLegId);
    if (!entry) {
      return null;
    }
    return { callerLegId: entry.callerLegId };
  }

  /**
   * Spec 017 RF-14: the caller hung up while the device was still ringing. The
   * dialled leg has to be ended too, or the phone keeps ringing for a call that no
   * longer exists.
   *
   * @returns true when a ringing leg was found for that caller.
   */
  async endRingingDeviceLeg(callerLegId: string): Promise<boolean> {
    let found = false;

    for (const [deviceLegId, entry] of this.deviceLegs) {
      if (entry.callerLegId !== callerLegId) {
        continue;
      }
      found = true;
      // Settle the wait before the entry goes: the caller is gone, so the bridge
      // must not later hand anybody to the mailbox on a leg that no longer exists.
      entry.callerGone = true;
      this.clearDeadline(entry);
      entry.answered?.(false);
      entry.answered = null;
      this.deviceLegs.delete(deviceLegId);
      await this.callControl.hangupCall(deviceLegId).catch(() => undefined);
    }

    if (found) {
      this.logger.log(`Ended the ringing device leg for caller ${callerLegId}.`);
    }
    return found;
  }

  /** Cancels the answer watchdog; the race is settled by the answer instead. */
  private clearDeadline(entry: DeviceLegEntry): void {
    if (entry.deadline !== null) {
      clearTimeout(entry.deadline);
      entry.deadline = null;
    }
  }

  /**
   * The user part of the user's current registration: the `sip_username` of the
   * latest issuance in the audit log. A credential request happens on every
   * session, so the newest unexpired one is the one the device is registered
   * with; an expired row means the device has nothing to be dialled on.
   */
  private async latestSipUsername(userId: number): Promise<string> {
    try {
      // Spec 003 RF-12, Spec 014: a credential lives for one hour. Dialling an
      // expired one can only end in an opaque "destination invalid", so the newest
      // *live* issuance is the only acceptable target.
      const issuance = await this.prisma.telephonyTokenLog.findFirst({
        where: { user_id: userId, expires_at: { gt: new Date() } },
        orderBy: { issued_at: 'desc' },
        select: { token_identifier: true },
      });
      if (!issuance) {
        this.logger.warn(
          `No live telephony credential for user ${userId}: the device is not registered, so no device leg can be dialled.`,
        );
        return '';
      }
      return await this.telnyxWebRtc.getCredentialSipUsername(issuance.token_identifier);
    } catch (error) {
      this.logger.error(
        `Failed to resolve the device SIP identity for user ${userId}: ${(error as Error).message}`,
      );
      return '';
    }
  }

  /** The caller's leg is presented under the user's own virtual number. */
  private async usersVirtualNumber(userId: number): Promise<string> {
    try {
      const user = await this.prisma.user.findFirst({
        where: { user_id: userId },
        select: { telnyx_number: true },
      });
      return user?.telnyx_number ?? '';
    } catch (error) {
      this.logger.error(
        `Failed to load the virtual number for user ${userId}: ${(error as Error).message}`,
      );
      return '';
    }
  }

  private callControlAppId(): string {
    return this.config.get<string>(TELNYX_CALL_CONTROL_APP_ENV) || '';
  }
}
