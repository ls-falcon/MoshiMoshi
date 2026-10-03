import { Injectable, Logger } from '@nestjs/common';

import type { CallAlertPort, IncomingCallAlert, RobocallHandoffPort, SpeechHandoff } from './silence-detection.ports';

/**
 * Default {@link CallAlertPort}.
 *
 * The real transport (FCM push and the ringing event) belongs to Spec 008, so
 * this implementation deliberately does nothing but log. It exists so the gate
 * has a valid default and so RF-5 is enforceable now: the gate must never call
 * this for a phantom or abandoned call, and a no-op default makes that absence
 * observable rather than something a future wiring could quietly reintroduce.
 */
@Injectable()
export class NoopCallAlertService implements CallAlertPort {
  private readonly logger = new Logger(NoopCallAlertService.name);

  async notifyIncomingCall(params: IncomingCallAlert): Promise<void> {
    // Intentionally inert until Spec 008 supplies the transport.
    this.logger.log(`(alert channel not yet bound) screening ${params.callControlId}`);
  }
}

/**
 * Default {@link RobocallHandoffPort}.
 *
 * Robocall classification is Spec 006. The gate's contract (RF-6) is to hand the
 * captured speech onwards; performing the classification is not this spec's
 * responsibility, so the default logs and drops. Swapping in the Spec 006
 * service requires no change to the gate.
 */
@Injectable()
export class NoopRobocallHandoffService implements RobocallHandoffPort {
  private readonly logger = new Logger(NoopRobocallHandoffService.name);

  async analyzeSpeech(handoff: SpeechHandoff): Promise<void> {
    this.logger.log(
      `(robocall analysis not yet bound) ${handoff.callControlId}: ${handoff.audioFrames.length} frame(s)`,
    );
  }
}
