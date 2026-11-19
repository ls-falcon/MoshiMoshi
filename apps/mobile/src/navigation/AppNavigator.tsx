import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Platform,
  Pressable,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { History, Settings2, UserRound, type LucideIcon } from 'lucide-react-native';

import { Text as AppText } from '../components/AppText';

import { isDirectRingPushPayload, isVoicemailPushPayload } from '@moshimoshi/shared';
import type { UserProfile, VoicemailSummary } from '@moshimoshi/shared';

import type { AuthenticatedSession, RegistrationSession } from '../api/auth';
import { signOut } from '../api/auth';
import { declineCall, fetchActiveScreening, sendToVoicemail } from '../api/calls';
import { setSessionRefreshedHandler, setUnauthorizedHandler } from '../api/client';
import { clearDeviceToken, registerDeviceToken } from '../api/device-token';
import { fetchUserProfile } from '../api/user';
import { deleteLocalVoicemail, deleteVoicemail, ensureLocalVoicemail, fetchVoicemails } from '../api/voicemails';
import { speakToCaller } from '../api/speech';
import { mirrorActivation, mirrorCancel } from '../api/exception';
import { getDatabase } from '../services/database/database';
import type { SqliteExecutor } from '../services/database/database';
import { openDeviceDatabase } from '../services/sync/local-prefix-store';
import { retryPendingMirror } from '../services/exception/exception-mirror';
import type { ExceptionMirrorPort } from '../services/exception/exception-mirror';
import { retryPendingProfileMirror } from '../services/profile/local-profile';
import { saveProfile } from '../api/profile';
import { readLocalException } from '../services/exception/local-exception';
import { clearSession, loadSession } from '../auth/session';
import type { ActiveCallTakeoverPayload } from '../modules/telecom/call-intent';
import { toDirectRingOffer } from '../modules/telecom/call-intent';
import { telecomCall } from '../modules/telecom/telecom-call-port';
import { RealtimeClient } from '../realtime/realtime-client';
import { TakeoverCoordinator } from '../services/telephony/takeover-coordinator';
import type { WebRtcCallManager } from '../services/telephony/webrtc-call-manager';
import {
  liveCallManager,
  releaseLiveCallManager,
} from '../services/telephony/live-call-manager';
import { DeviceTokenSync } from '../services/notifications/device-token.service';
import { downloadPendingVoicemails } from '../services/voicemails/voicemail-downloads';
import { firebaseMessaging, subscribeToForegroundMessages } from '../services/notifications/firebase-messaging';
import {
  clearCachedProfile,
  loadCachedProfile,
  saveCachedProfile,
} from '../services/storage/profile-cache';
import { ActiveCallScreen } from '../screens/call/ActiveCallScreen';
import { CallDetailScreen } from '../screens/call/CallDetailScreen';
import { CallHistoryScreen } from '../screens/call/CallHistoryScreen';
import { TakeoverOfferScreen } from '../screens/call/TakeoverOfferScreen';import { VoicemailInboxScreen } from '../screens/call/VoicemailInboxScreen';
import { VoicemailPlayerScreen } from '../screens/call/VoicemailPlayerScreen';
import { InitialScreen } from '../screens/auth/InitialScreen';
import { LoginScreen } from '../screens/auth/LoginScreen';
import { RegisterScreen } from '../screens/auth/RegisterScreen';
import { BlacklistWhitelistScreen } from '../screens/settings/BlacklistWhitelistScreen';
import { flushPersonalListSync } from '../services/lists/personal-list-sync';
import { BlockedPrefixesScreen } from '../screens/settings/BlockedPrefixesScreen';
import { ConfigurationScreen } from '../screens/settings/ConfigurationScreen';
import type { ConfigRoute } from '../screens/settings/ConfigurationScreen';
import { UserStatusScreen } from '../screens/settings/UserStatusScreen';
import { TemporaryExceptionScreen } from '../screens/settings/TemporaryExceptionScreen';
import { UserProfileScreen } from '../screens/user/UserProfileScreen';

/**
 * State-based navigation matching the `figmaPrototipes` flow (no navigation
 * dependency, per the mobile stack in AGENTS.md §3).
 *
 * Flow: `initial` (login-or-register landing) -> `login` | `register` -> the
 * signed-in shell with a bottom navigation bar (history / configuration /
 * profile). Configuration drills into the prefix, blacklist/whitelist, and user
 * status sub-screens. A takeover offer from the realtime channel (or a push)
 * covers the shell until it is answered or declined, then returns the user to
 * exactly where they were.
 *
 * Registration lands directly on the shell. Since 2026-10-05 there is no SMS
 * verification step, so the session comes back with the registration response.
 */

/**
 * A signed-in session plus the assigned virtual number. The number is seeded at
 * registration, then restored from cache and refreshed via `GET /users/me` so it
 * survives a cold start and a plain sign-in alike.
 */
type DashboardSession = AuthenticatedSession & {
  firstName?: string;
  lastName?: string;
  telnyxNumber?: string | null;
};

export type Tab = 'history' | 'configuration' | 'profile';
type AuthRoute = 'initial' | 'login' | 'register';

export interface AppNavigatorProps {
  /** Builds the realtime channel client. Injectable so navigation can be tested. */
  createRealtimeClient?: () => RealtimeClient;
  /**
   * Handles the user answering an offer. When provided it takes precedence over
   * {@link createCallManager}  Ethe legacy test seam an orchestrator plugs into.
   * With neither, answering opens the in-call screen on the real media path.
   */
  onAnswerOffer?: (offer: ActiveCallTakeoverPayload, session: DashboardSession) => void;
  /**
   * Builds the live-call manager that the in-call screen drives (Spec 014
   * RF-4). Injected so tests exercise the offer flow without the Telnyx SDK; the
   * production value lives in `create-call-manager.ts` and is passed by `App.tsx`
   * so this module never imports the native SDK.
   */
  createCallManager?: (accessToken: string) => WebRtcCallManager;
  /**
   * Registers this device for FCM takeover prompts for the lifetime of a session
   * (Spec 009 RF-13/RF-16). Injected so tests exercise the wiring without the
   * native Firebase module.
   */
  createDeviceTokenSync?: (accessToken: string) => DeviceTokenSync;
}

/** Merges the stored profile fields into the in-memory session. */
function applyProfile(session: DashboardSession, profile: UserProfile): DashboardSession {
  return {
    ...session,
    firstName: profile.firstName,
    lastName: profile.lastName,
    telnyxNumber: profile.telnyxNumber,
  };
}

const defaultCreateRealtimeClient = () => new RealtimeClient();

const defaultCreateDeviceTokenSync = (accessToken: string) =>
  new DeviceTokenSync(accessToken, firebaseMessaging, {
    registerDeviceToken,
    clearDeviceToken,
  });

export function AppNavigator({
  createRealtimeClient = defaultCreateRealtimeClient,
  onAnswerOffer,
  createCallManager,
  createDeviceTokenSync = defaultCreateDeviceTokenSync,
}: AppNavigatorProps = {}) {
  const [authRoute, setAuthRoute] = useState<AuthRoute>('initial');
  const [session, setSession] = useState<DashboardSession | null>(null);
  const [tab, setTab] = useState<Tab>('history');
  const [configRoute, setConfigRoute] = useState<ConfigRoute>('configuration');
  const [offer, setOffer] = useState<ActiveCallTakeoverPayload | null>(null);
  const [activeCall, setActiveCall] = useState<{
    offer: ActiveCallTakeoverPayload;
    manager: WebRtcCallManager;
  } | null>(null);
  const [voicemailPlayer, setVoicemailPlayer] = useState<VoicemailSummary | null>(null);
  /** Spec 019 RF-13: a notification tap plays; opening from the inbox does not. */
  const [voicemailAutoPlay, setVoicemailAutoPlay] = useState(false);
  /** Spec 004 RF-23: the call whose detail is open, or null on the shell. */
  const [callDetailId, setCallDetailId] = useState<number | null>(null);
  const [deviceDb, setDeviceDb] = useState<SqliteExecutor | null>(null);
  const clientRef = useRef<RealtimeClient | null>(null);
  /** Latest session, read by the 401 handler without re-registering it. */
  const sessionRef = useRef<DashboardSession | null>(null);
  /** The single offer presenter, rebuilt whenever the session changes. */
  const coordinatorRef = useRef<TakeoverCoordinator | null>(null);
  /** The current session's device-token sync, so sign-out can forget the row. */
  const deviceTokenSyncRef = useRef<DeviceTokenSync | null>(null);
  /** Latest answer handlers, read by the coordinator without re-creating it. */
  const onAnswerOfferRef = useRef(onAnswerOffer);
  const createCallManagerRef = useRef(createCallManager);

  /**
   * Boot-time session restore. A stored session replaces the auth flow as soon as
   * it is read, so a user with valid tokens does not sign in again on every cold
   * start. The read is async, so the initial render is still the landing screen.
   */
  useEffect(() => {
    let cancelled = false;

    void loadSession().then((stored) => {
      if (cancelled || stored === null) {
        return;
      }
      setSession((current) => current ?? stored);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    onAnswerOfferRef.current = onAnswerOffer;
    createCallManagerRef.current = createCallManager;
  }, [onAnswerOffer, createCallManager]);

  /**
   * The session's single live-call manager (Spec 014, Spec 017).
   *
   * Delegated to the process registry so the FCM handler that pre-warms the
   * registration and this navigator drive the same Telnyx client:
   * `null` only means no factory was injected, so there is no media path to drive.
   */
  const liveManager = useCallback((accessToken: string): WebRtcCallManager | null => {
    const factory = createCallManagerRef.current;
    if (!factory) {
      return null;
    }
    return liveCallManager(accessToken, factory);
  }, []);

  /**
   * The single session-ending routine. Spec 012's unauthorized response and
   * Spec 013's user-initiated sign-out both call it, so there is exactly one
   * place that clears the session, the offer, the cache, and the route, and the
   * two paths cannot drift.
   *
   * It never awaits a network call, so an unreachable server does not delay or
   * prevent the return to the initial screen (Spec 013 RF-12, RF-9). It is a
   * no-op when no session is present (Spec 012 RF-6), and clearing is idempotent
   * so several concurrent calls collapse into one logout.
   */
  const endSession = useCallback(() => {
    const current = sessionRef.current;
    if (current === null) {
      return;
    }
    setSession(null);
    setOffer(null);
    setActiveCall(null);
    setTab('history');
    setConfigRoute('configuration');
    setCallDetailId(null);
    setAuthRoute('initial');
    // Spec 009 RF-16: only a real session end forgets the push token. A rebuild
    // or remount calls `stop()` instead, which leaves the row intact.
    void deviceTokenSyncRef.current?.forget().catch(() => undefined);
    deviceTokenSyncRef.current = null;
    // Spec 014: the registration belongs to the session, so signing out releases
    // it instead of leaving a client registered for a user who left.
    releaseLiveCallManager();
    void clearSession().catch(() => undefined);
    void clearCachedProfile(current.userId).catch(() => undefined);
  }, []);

  /**
   * Spec 013 RF-4, RF-9: revoke the presented session server-side, then end the
   * local session. The revoke is fire-and-forget  Eawaiting it would delay, or
   * offline prevent, the return to the initial screen. The push-registration
   * token is forgotten by the device-token teardown that runs once the session
   * clears (Spec 009 RF-16, RF-5).
   */
  const handleSignOut = useCallback(() => {
    const current = sessionRef.current;
    if (current !== null) {
      void signOut(current.refreshToken).catch(() => undefined);
    }
    endSession();
  }, [endSession]);

  /**
   * Spec 012: any unauthorized response ends the local session and returns to the
   * initial screen. The handler is a no-op when no session is present, so a
   * rejected sign-in (which is also a 401) is left for `LoginScreen` to report
   * (RF-6). Network failures never reach it (RF-4), and clearing is idempotent, so
   * several concurrent 401s collapse into one logout (edge case).
   */
  useEffect(() => {
    setUnauthorizedHandler(() => {
      endSession();
    });

    return () => setUnauthorizedHandler(null);
  }, [endSession]);

  /**
   * Spec 002 RF-5: when the client silently rotates an expired access token, the
   * navigator adopts the new pair so every call site that threads
   * `session.accessToken` (history, prefixes, profile, realtime, device sync)
   * picks it up on the next render. `sessionRef` is updated synchronously too, so
   * a read taken before the re-render  Ethe takeover coordinator's `getSession`  E   * sees the fresh token as well.
   */
  useEffect(() => {
    setSessionRefreshedHandler((refreshed) => {
      const current = sessionRef.current;
      if (current === null) {
        return;
      }
      const next: DashboardSession = {
        ...current,
        userId: refreshed.userId,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
      };
      sessionRef.current = next;
      setSession(next);
    });

    return () => setSessionRefreshedHandler(null);
  }, []);

  const accessToken = session?.accessToken ?? null;
  const userId = session?.userId ?? null;

  useEffect(() => {
    if (userId === null) {
      return undefined;
    }

    void flushPersonalListSync().catch(() => undefined);
  }, [userId]);

  /**
   * Spec 020: the exception screen and its mirror both need the device database.
   * Resolved once per session; a failure leaves the screen unrendered rather than
   * offering an activation that could not be enforced locally.
   */
  useEffect(() => {
    let cancelled = false;

    void getDatabase(openDeviceDatabase)
      .then((db) => {
        if (!cancelled) {
          setDeviceDb(db);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Spec 017 RF-2: a direct-ring call is announced by push, because there is no
   * realtime frame for it and the app is not registered while it sits idle.
   *
   * The order matters: `beginOffer` starts the SIP registration, and only then is
   * the call presented. The cloud dials a moment later, so the invite lands on a
   * device that is ready to receive it.
   */
  useEffect(() => {
    if (accessToken === null) {
      return undefined;
    }

    const unsubscribe = subscribeToForegroundMessages((data) => {
      // Spec 019 RF-13: a voicemail announced while the app is in the foreground
      // is downloaded now, not when the user eventually opens it.
      if (isVoicemailPushPayload(data)) {
        void downloadPendingVoicemails(accessToken).catch(() => undefined);
        return;
      }

      if (!isDirectRingPushPayload(data)) {
        return;
      }

      const manager = liveManager(accessToken);
      if (manager === null) {
        return;
      }

      const offer = toDirectRingOffer(data);
      manager.beginOffer(offer);
      void coordinatorRef.current?.presentOffer(offer);
    });

    return unsubscribe;
  }, [accessToken, liveManager]);

  const exceptionPort = useMemo<ExceptionMirrorPort>(
    () => ({ activate: mirrorActivation, cancel: mirrorCancel }),
    [],
  );

  /**
   * Spec 014 RF-4, RF-7 to RF-13: the one place both offer transports converge.
   *
   * The realtime frame (foreground) and the FCM push (locked/background) both
   * carry the same payload, and the coordinator guarantees exactly one surface
   * per call. The realtime effect below feeds it; the push is handled in
   * `index.ts` and reaches this coordinator through the same native module.
   *
   * It is torn down with the session, so a signed-out device can never be
   * offered a call it has no means to settle (RF-14).
   */
  useEffect(() => {
    if (accessToken === null) {
      coordinatorRef.current = null;
      return undefined;
    }

    const coordinator = new TakeoverCoordinator({
      telecom: telecomCall,
      getSession: () => sessionRef.current,
      declineCall,
      sendToVoicemail,
      resolveExceptionMode: async () =>
        deviceDb === null ? null : ((await readLocalException(deviceDb))?.mode ?? null),
      showOverlay: (next) => setOffer(next),
      hideSurface: () => setOffer(null),
      startConversation: (next) => {
        const current = sessionRef.current;
        if (current === null) {
          return;
        }

        const legacyHandler = onAnswerOfferRef.current;
        if (legacyHandler) {
          legacyHandler(next, current);
          return;
        }

        const manager = liveManager(current.accessToken);
        if (manager === null) {
          return;
        }
        manager.beginOffer({
          callControlId: next.callControlId,
          callerNumber: next.callerNumber,
          startedAtMs: next.startedAtMs,
        });
        setActiveCall({ offer: next, manager });
      },
    });
    coordinatorRef.current = coordinator;
    const detach = coordinator.attach();

    return () => {
      detach();
      coordinatorRef.current = null;
    };
  }, [accessToken, deviceDb, liveManager]);

  /**
   * Spec 014: the notification is the background surface, and it hands the
   * offer back through the launch intent. Consume it once the session is ready
   * (cold start) and whenever the app returns to the foreground (the
   * notification was tapped while the process was alive). Answering from the
   * notification action answers the native connection first; the coordinator
   * then starts the WebRTC leg.
   *
   * Spec 019 RF-19 rides the same effect: a voicemail notification hands back a
   * message id, which opens the inbox and then that message's player. The id is
   * resolved against the owner's list rather than trusting the notification, so a
   * message deleted elsewhere opens the inbox instead of a player with nothing to
   * play.
   */
  useEffect(() => {
    if (accessToken === null) {
      return undefined;
    }

    let cancelled = false;

    const openVoicemail = (voicemailId: number) => {
      setTab('configuration');
      setConfigRoute('voicemails');
      void fetchVoicemails(accessToken)
        .then(async (items) => {
          if (cancelled) {
            return;
          }
          const item = items.find((entry) => entry.voicemailId === voicemailId);
          if (!item) {
            return;
          }

          try {
            // Spec 019 RF-13: the player reads the local file only, so the
            // notification must not open it before the audio exists.
            await ensureLocalVoicemail(accessToken, item.voicemailId, item.status);
          } catch {
            // Stay in the inbox: the row keeps its pending state and retry.
            return;
          }

          if (cancelled) {
            return;
          }
          setVoicemailAutoPlay(true);
          setVoicemailPlayer(item);
        })
        .catch(() => undefined);
    };

    const consume = () => {
      // Spec 020 RF-15: a window activated offline retries its mirror whenever the
      // app comes back to the foreground. It never blocks rendering or the call
      // path, and a second failure just leaves the pending state visible.
      if (deviceDb !== null) {
        void retryPendingMirror(deviceDb, exceptionPort, accessToken).catch(() => undefined);
        // Spec 022 RF-13: a profile chosen offline reaches the cloud here.
        void retryPendingProfileMirror(deviceDb, { save: saveProfile }, accessToken).catch(
          () => undefined,
        );
      }

      // Spec 019 RF-13: a message downloaded while the app was closed is retried
      // as soon as the app is back, before the user opens the inbox.
      void downloadPendingVoicemails(accessToken).catch(() => undefined);

      void telecomCall
        .consumeLaunchVoicemail()
        .then((voicemailId) => {
          if (cancelled || voicemailId === null) {
            return;
          }
          openVoicemail(voicemailId);
        })
        .catch(() => undefined);

      void telecomCall
        .consumeLaunchOffer()
        .then((pending) => {
          if (cancelled || pending === null) {
            return;
          }
          const coordinator = coordinatorRef.current;
          if (coordinator === null) {
            return;
          }

          const next: ActiveCallTakeoverPayload = {
            callControlId: pending.callControlId,
            callerNumber: pending.callerNumber,
            startedAtMs: pending.startedAtMs,
            // Spec 018, 016, 009: the notification carries the screening context
            // too, so the screen it opens is the one the realtime frame would
            // have drawn — name result, identity and the real deadline.
            ...(pending.nameMatch !== undefined ? { nameMatch: pending.nameMatch } : {}),
            ...(pending.callerIdentity !== undefined
              ? { callerIdentity: pending.callerIdentity }
              : {}),
            ...(pending.deadlineAtMs !== undefined
              ? { deadlineAtMs: pending.deadlineAtMs }
              : {}),
            // Spec 017 RF-17: a whitelisted call keeps the plain incoming-call
            // surface; the assistant is not part of that call.
            ...(pending.directRing === true ? { directRing: true } : {}),
          };
          coordinator.adoptOffer(next);

          if (pending.autoAnswer) {
            void telecomCall
              .answerIncomingCall(pending.callControlId)
              .catch(() => undefined)
              .then(() => coordinator.answer());
          }
        })
        .catch(() => undefined);

      // Spec 009 RF-8: the realtime frames are live broadcasts, so a socket that
      // was down when the offer was provisioned — or an app launched from the
      // notification — has no name result, no reason and no real deadline. The
      // snapshot is the catch-up read that completes the surface.
      void fetchActiveScreening(accessToken)
        .then((snapshot) => {
          if (cancelled || snapshot === null) {
            return;
          }
          const current = coordinatorRef.current;
          if (current === null) {
            return;
          }
          current.adoptOffer({
            callControlId: snapshot.callControlId,
            callerNumber: snapshot.callerNumber,
            startedAtMs: snapshot.startedAtMs,
            deadlineAtMs: snapshot.deadlineAtMs,
            ...(snapshot.nameMatch ? { nameMatch: snapshot.nameMatch } : {}),
            ...(snapshot.callerIdentity ? { callerIdentity: snapshot.callerIdentity } : {}),
            ...(snapshot.transcript.length > 0 ? { transcript: snapshot.transcript } : {}),
          });
        })
        .catch(() => undefined);
    };

    consume();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        consume();
      }
    });

    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [accessToken, deviceDb, exceptionPort]);

  /**
   * Opens the per-user realtime channel for the lifetime of the session. A
   * takeover frame raises the offer overlay; the socket is torn down when the
   * token changes or the navigator unmounts, so a stale channel never survives a
   * sign-out.
   */
  useEffect(() => {
    if (accessToken === null) {
      return undefined;
    }

    const client = createRealtimeClient();
    clientRef.current = client;
    client.onTakeover((incoming) => {
      // Routed through the coordinator so a realtime frame and an FCM push for
      // the same call produce one surface, not two (Spec 014 RF-12).
      void coordinatorRef.current?.presentOffer(incoming);
    });
    client.onScreeningUpdate?.((update) => {
      // Spec 009 RF-8: the backend restarted the decision window when the reason
      // arrived; keep the local dismissal timer in step with it.
      if (update.deadlineAtMs !== undefined) {
        coordinatorRef.current?.extendOffer(update.callControlId, update.deadlineAtMs);
      }
      // Spec 018: append the live transcript to the offer on screen.
      setOffer((current) => {
        if (current === null || current.callControlId !== update.callControlId) {
          return current;
        }
        return {
          ...current,
          nameMatch: update.nameMatch,
          deadlineAtMs: update.deadlineAtMs ?? current.deadlineAtMs,
          // Spec 006: a verdict update carries no fragments, so keep the transcript
          // that is already on screen instead of blanking it.
          transcript:
            update.fragments.length > 0
              ? update.fragments.map((fragment) => fragment.text).join(' ')
              : current.transcript,
          deepfake: update.deepfake ?? current.deepfake,
        };
      });
    });
    client.onOfferWithdrawn?.((update) => {
      // Spec 014 RF-9: the caller left or the window closed; dismiss the surface.
      coordinatorRef.current?.withdraw(update.callControlId);
    });
    client.start(() => accessToken);

    return () => {
      client.stop();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [accessToken, createRealtimeClient]);

  /**
   * Keeps the backend's stored FCM token in step with the signed-in session
   * (Spec 009 RF-13 register, RF-16 forget). Registration is best-effort and off
   * the call's critical path.
   */
  useEffect(() => {
    if (accessToken === null) {
      return undefined;
    }

    const sync = createDeviceTokenSync(accessToken);
    deviceTokenSyncRef.current = sync;
    sync.start();

    return () => {
      void sync.stop();
      if (deviceTokenSyncRef.current === sync) {
        deviceTokenSyncRef.current = null;
      }
    };
  }, [accessToken, createDeviceTokenSync]);

  /**
   * Rehydrates the assigned virtual number after a cold start or a sign-in.
   *
   * The number is the backend's to own (AGENTS.md 2.1), so it is never assumed
   * from local state: the cached copy is shown first for instant, offline
   * display, then `GET /users/me` refreshes it and re-primes the cache. A failed
   * fetch leaves the cached value in place rather than blanking the profile.
   */
  useEffect(() => {
    if (userId === null || accessToken === null) {
      return undefined;
    }

    let cancelled = false;

    void loadCachedProfile(userId).then((cached) => {
      if (cancelled || cached === null) {
        return;
      }
      setSession((current) =>
        current === null ? current : applyProfile(current, cached),
      );
    });

    void fetchUserProfile(accessToken)
      .then((profile) => {
        if (cancelled) {
          return undefined;
        }
        setSession((current) => (current === null ? current : applyProfile(current, profile)));
        // Stored under the profile owner's key, which the loader re-checks, so a
        // response for a different account can never poison this user's cache.
        return saveCachedProfile(profile);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [userId, accessToken]);

  /**
   * Android hardware back button. Kept deliberately shallow: it unwinds one
   * level of the state-based flow (offer -> config sub-screen -> history tab)
   * and otherwise lets the OS close the app. It is not a navigation history, so
   * a deep link or native stack (see the migration note above) is still the
   * right move once detail screens arrive.
   */
  useEffect(() => {
    if (Platform.OS !== 'android') {
      return undefined;
    }

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (offer !== null && session !== null) {
        // Back on an offer is a decline (RF-7): the coordinator owns the
        // server-side decline and clearing the surface.
        void coordinatorRef.current?.decline();
        return true;
      }

      if (session === null) {
        if (authRoute !== 'initial') {
          setAuthRoute('initial');
          return true;
        }
        return false;
      }

      if (tab === 'configuration' && configRoute !== 'configuration') {
        setConfigRoute('configuration');
        return true;
      }

      if (callDetailId !== null) {
        setCallDetailId(null);
        return true;
      }

      if (tab !== 'history') {
        setTab('history');
        return true;
      }

      return false;
    });

    return () => {
      subscription.remove();
    };
  }, [offer, session, authRoute, tab, configRoute, callDetailId]);

  if (voicemailPlayer !== null && session !== null) {
    const item = voicemailPlayer;
    return (
      <VoicemailPlayerScreen
        voicemailId={item.voicemailId}
        callerNumber={item.callerNumber}
        transcript={item.transcript}
        autoPlay={voicemailAutoPlay}
        onBack={() => {
          setVoicemailAutoPlay(false);
          setVoicemailPlayer(null);
        }}
        onDelete={() => {
          void (async () => {
            await deleteLocalVoicemail(item.voicemailId).catch(() => undefined);
            await deleteVoicemail(session.accessToken, item.voicemailId).catch(() => undefined);
            setVoicemailAutoPlay(false);
            setVoicemailPlayer(null);
            setConfigRoute('voicemails');
          })();
        }}
      />
    );
  }

  if (activeCall !== null && session !== null) {
    return (
      <ActiveCallScreen
        manager={activeCall.manager}
        offer={activeCall.offer}
        onClose={() => setActiveCall(null)}
      />
    );
  }

  if (offer !== null && session !== null) {
    return (
      <TakeoverOfferScreen
        offer={offer}
        onAnswer={() => {
          // The coordinator hands the offer to the conversation screen, or to
          // the injected legacy handler, and clears the overlay itself.
          void coordinatorRef.current?.answer();
        }}
        onDecline={() => {
          // The coordinator declines server-side (fire-and-forget: the backend
          // enforces the deadline) and clears the overlay.
          void coordinatorRef.current?.decline();
        }}
        onVoicemail={() => {
          // Spec 019 RF-3: the caller is not rejected, the mailbox takes over.
          void coordinatorRef.current?.voicemail();
        }}
        onSpeak={async (request) => {
          // Spec 021: the assistant says the user's phrase on this call.
          await speakToCaller(session.accessToken, offer.callControlId, request);
        }}
      />
    );
  }

  /**
   * Spec 004 RF-23: the call detail is a full screen, not a panel over the shell,
   * because it is where the user reads a transcript and files a report. It sits
   * below the offer and in-call surfaces so an incoming call always wins.
   */
  if (callDetailId !== null && session !== null) {
    return (
      <CallDetailScreen
        accessToken={session.accessToken}
        callId={callDetailId}
        onBack={() => setCallDetailId(null)}
      />
    );
  }

  if (session === null) {
    if (authRoute === 'register') {
      return (
        <RegisterScreen
          onBackToInitial={() => setAuthRoute('initial')}
          onRegistered={(registered: RegistrationSession | null) => {
            if (registered === null) {
              // Generic acknowledgement for an already-registered email: no
              // session was issued, so the screen keeps the user here.
              return;
            }
            setSession({
              userId: registered.user.userId,
              accessToken: registered.accessToken,
              refreshToken: registered.refreshToken,
              firstName: registered.user.firstName,
              lastName: registered.user.lastName,
              telnyxNumber: registered.user.telnyxNumber,
            });
            setTab('history');
          }}
        />
      );
    }

    if (authRoute === 'login') {
      return (
        <LoginScreen
          onLoggedIn={(next) => {
            setSession(next);
            setTab('history');
          }}
          onBackToInitial={() => setAuthRoute('initial')}
          onGoToRegister={() => setAuthRoute('register')}
        />
      );
    }

    return (
      <InitialScreen
        onGoToLogin={() => setAuthRoute('login')}
        onGoToRegister={() => setAuthRoute('register')}
      />
    );
  }

  return (
    <SignedInShell
      session={session}
      tab={tab}
      configRoute={configRoute}
      onChangeTab={(next) => {
        setTab(next);
        setConfigRoute('configuration');
      }}
      onChangeConfigRoute={setConfigRoute}
      onOpenVoicemail={(item) => {
        setVoicemailAutoPlay(false);
        setVoicemailPlayer(item);
      }}
      onOpenCall={(callId) => setCallDetailId(callId)}
      deviceDb={deviceDb}
      exceptionPort={exceptionPort}
      onProfileUpdated={(profile) => {
        setSession((current) => (current === null ? current : applyProfile(current, profile)));
        void saveCachedProfile(profile).catch(() => undefined);
      }}
      onSignOut={handleSignOut}
    />
  );
}

function SignedInShell({
  session,
  tab,
  configRoute,
  onChangeTab,
  onChangeConfigRoute,
  onOpenVoicemail,
  onOpenCall,
  deviceDb,
  exceptionPort,
  onProfileUpdated,
  onSignOut,
}: {
  session: DashboardSession;
  tab: Tab;
  configRoute: ConfigRoute;
  onChangeTab: (tab: Tab) => void;
  onChangeConfigRoute: (route: ConfigRoute) => void;
  onOpenVoicemail: (item: VoicemailSummary) => void;
  onOpenCall: (callId: number) => void;
  deviceDb: SqliteExecutor | null;
  exceptionPort: ExceptionMirrorPort;
  onProfileUpdated: (profile: UserProfile) => void;
  onSignOut: () => void;
}) {
  const insets = useSafeAreaInsets();

  const content = (() => {
    if (tab === 'configuration') {
      if (configRoute === 'blocked-prefixes') {
        return (
          <BlockedPrefixesScreen
            accessToken={session.accessToken}
            onBack={() => onChangeConfigRoute('configuration')}
          />
        );
      }
      if (configRoute === 'blacklist-whitelist') {
        return <BlacklistWhitelistScreen onBack={() => onChangeConfigRoute('configuration')} />;
      }
      if (configRoute === 'user-status' && deviceDb !== null) {
        return (
          <UserStatusScreen
            db={deviceDb}
            accessToken={session.accessToken}
            onBack={() => onChangeConfigRoute('configuration')}
          />
        );
      }
      if (configRoute === 'voicemails') {
        return (
          <VoicemailInboxScreen
            accessToken={session.accessToken}
            onBack={() => onChangeConfigRoute('configuration')}
            onOpen={onOpenVoicemail}
          />
        );
      }
      if (configRoute === 'exception' && deviceDb !== null) {
        return (
          <TemporaryExceptionScreen
            db={deviceDb}
            accessToken={session.accessToken}
            port={exceptionPort}
            onBack={() => onChangeConfigRoute('configuration')}
          />
        );
      }
      // Both screens need the device database. Rendering the configuration list
      // while it opens would look like the tap did nothing.
      if (configRoute === 'user-status' || configRoute === 'exception') {
        return (
          <View
            testID="config-database-loading"
            className="flex-1 items-center justify-center bg-canvas"
          >
            <ActivityIndicator color="#6452dd" />
          </View>
        );
      }
      return <ConfigurationScreen onNavigate={onChangeConfigRoute} />;
    }

    if (tab === 'profile') {
      return (
        <UserProfileScreen
          accessToken={session.accessToken}
          firstName={session.firstName}
          lastName={session.lastName}
          telnyxNumber={session.telnyxNumber}
          onProfileUpdated={onProfileUpdated}
          onSignOut={onSignOut}
        />
      );
    }

    return <CallHistoryScreen accessToken={session.accessToken} onOpenCall={onOpenCall} />;
  })();

  return (
    <View className="flex-1 bg-canvas">
      <View className="flex-1">{content}</View>
      <BottomNavigation activeTab={tab} onChange={onChangeTab} />
      <View className="bg-card" style={{ height: insets.bottom }} />
    </View>
  );
}

const TABS: readonly { key: Tab; label: string; icon: LucideIcon }[] = [
  { key: 'history', label: 'Llamadas', icon: History },
  { key: 'configuration', label: 'Configuración', icon: Settings2 },
  { key: 'profile', label: 'Perfil', icon: UserRound },
];

function BottomNavigation({
  activeTab,
  onChange,
}: {
  activeTab: Tab;
  onChange: (tab: Tab) => void;
}) {
  return (
    <View className="flex-row items-center justify-around border-t border-line bg-card px-3 py-2">
      {TABS.map((item) => {
        const active = item.key === activeTab;
        const Icon = item.icon;
        return (
          <Pressable
            key={item.key}
            testID={`tab-${item.key}`}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: active }}
            onPress={() => onChange(item.key)}
            className={`min-h-[48px] min-w-[92px] items-center rounded-icon px-4 py-2 ${
              active ? 'bg-brand-soft' : ''
            }`}
          >
            <Icon size={20} color={active ? '#5b49d1' : '#6b667a'} strokeWidth={1.75} />
            <AppText
              className={`mt-1 text-[11px] font-semibold ${
                active ? 'text-brand-deep' : 'text-muted'
              }`}
            >
              {item.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
