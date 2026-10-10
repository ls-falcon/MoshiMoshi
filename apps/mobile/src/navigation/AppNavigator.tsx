import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { AuthenticatedSession, RegistrationSession } from '../api/auth';
import { declineCall } from '../api/calls';
import { clearDeviceToken, registerDeviceToken } from '../api/device-token';
import { loadSession } from '../auth/session';
import type { ActiveCallTakeoverPayload } from '../modules/telecom/call-intent';
import { RealtimeClient } from '../realtime/realtime-client';
import { DeviceTokenSync } from '../services/notifications/device-token.service';
import { firebaseMessaging } from '../services/notifications/firebase-messaging';
import { CallHistoryScreen } from '../screens/call/CallHistoryScreen';
import { TakeoverOfferScreen } from '../screens/call/TakeoverOfferScreen';
import { LoginScreen } from '../screens/auth/LoginScreen';
import { RegisterScreen } from '../screens/auth/RegisterScreen';

/**
 * Minimal state-based auth flow (no navigation dependency, per the mobile stack
 * in AGENTS.md §3). Each route is a plain screen with typed callbacks, so the
 * screens stay independent of how they are mounted.
 *
 * `history` is reachable from the dashboard rather than replacing it: the
 * dashboard is still the RF-22 landing point pending its own specification, so
 * the call log hangs off it instead of displacing it.
 *
 * Registration lands directly on the dashboard. Since 2026-10-05 there is no SMS
 * verification step, so the session comes back with the registration response.
 */

/** A signed-in session plus the virtual number assigned at registration. */
type DashboardSession = AuthenticatedSession & { telnyxNumber?: string };

type Route =
  | { name: 'login' }
  | { name: 'register' }
  | { name: 'dashboard'; session: DashboardSession }
  | { name: 'history'; session: DashboardSession }
  | { name: 'takeover'; session: DashboardSession; offer: ActiveCallTakeoverPayload };

export interface AppNavigatorProps {
  /**
   * Builds the realtime channel client. Injectable so navigation can be tested
   * without opening a socket; production uses the platform WebSocket.
   */
  createRealtimeClient?: () => RealtimeClient;
  /**
   * Handles the user answering an offer. Until the native control channel that
   * carries the user's call leg exists, this is the seam an orchestrator plugs
   * into; with no handler, answering is a no-op and only declining is wired.
   */
  onAnswerOffer?: (offer: ActiveCallTakeoverPayload, session: DashboardSession) => void;
  /**
   * Registers this device for FCM takeover prompts for the lifetime of a session
   * (Spec 009 RF-13/RF-16). Injected so tests exercise the wiring without the
   * native Firebase module; the default talks to Firebase and the backend.
   */
  createDeviceTokenSync?: (accessToken: string) => DeviceTokenSync;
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
  createDeviceTokenSync = defaultCreateDeviceTokenSync,
}: AppNavigatorProps = {}) {
  const [route, setRoute] = useState<Route>({ name: 'login' });
  const clientRef = useRef<RealtimeClient | null>(null);

  /**
   * Boot-time session restore.
   *
   * A stored session replaces the login screen as soon as it is read, so a user
   * with valid tokens does not have to sign in again on every cold start. The
   * read is async, so the initial render is still the login screen and this is a
   * no-op when nothing is stored.
   */
  useEffect(() => {
    let cancelled = false;

    void loadSession().then((session) => {
      if (cancelled || session === null) {
        return;
      }
      setRoute((current) =>
        current.name === 'login' ? { name: 'dashboard', session } : current,
      );
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const accessToken =
    route.name === 'login' || route.name === 'register' ? null : route.session.accessToken;

  /**
   * Opens the per-user realtime channel for the lifetime of the session.
   *
   * A takeover frame navigates to the offer screen; the socket is torn down when
   * the token changes or the navigator unmounts, so a stale channel never
   * survives a sign-out.
   */
  useEffect(() => {
    if (accessToken === null) {
      return undefined;
    }

    const client = createRealtimeClient();
    clientRef.current = client;
    client.onTakeover((offer) => {
      setRoute((current) =>
        current.name === 'login' || current.name === 'register'
          ? current
          : { name: 'takeover', session: current.session, offer },
      );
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
   * (Spec 009 RF-13 register, RF-16 forget). Registration is best-effort and
   * off the call's critical path; a failure only means push cannot wake this
   * device, which the realtime channel still covers while the app is open.
   */
  useEffect(() => {
    if (accessToken === null) {
      return undefined;
    }

    const sync = createDeviceTokenSync(accessToken);
    sync.start();

    return () => {
      void sync.stop();
    };
  }, [accessToken, createDeviceTokenSync]);

  if (route.name === 'takeover') {
    return (
      <TakeoverOfferScreen
        offer={route.offer}
        onAnswer={() => {
          if (onAnswerOffer === undefined) {
            return;
          }
          onAnswerOffer(route.offer, route.session);
          setRoute({ name: 'dashboard', session: route.session });
        }}
        onDecline={() => {
          // Fire-and-forget: the backend enforces the deadline and records a
          // missed call if this best-effort decline never lands.
          void declineCall(route.session.accessToken, route.offer.callControlId).catch(
            () => undefined,
          );
          setRoute({ name: 'dashboard', session: route.session });
        }}
      />
    );
  }

  if (route.name === 'register') {
    return (
      <RegisterScreen
        onRegistered={(session: RegistrationSession | null) => {
          if (session === null) {
            // Generic acknowledgement for an already-registered email: no session
            // was issued, so the screen keeps the user here with its explanation.
            return;
          }
          setRoute({
            name: 'dashboard',
            session: {
              accessToken: session.accessToken,
              refreshToken: session.refreshToken,
              telnyxNumber: session.user.telnyxNumber,
            },
          });
        }}
      />
    );
  }

  if (route.name === 'history') {
    return (
      <CallHistoryScreen
        accessToken={route.session.accessToken}
        onBack={() => setRoute({ name: 'dashboard', session: route.session })}
      />
    );
  }

  if (route.name === 'dashboard') {
    return (
      <DashboardPlaceholder
        session={route.session}
        onOpenHistory={() => setRoute({ name: 'history', session: route.session })}
      />
    );
  }

  return (
    <LoginScreen
      onLoggedIn={(session) => setRoute({ name: 'dashboard', session })}
      onGoToRegister={() => setRoute({ name: 'register' })}
    />
  );
}

/**
 * Landing point for RF-22 until a dashboard specification exists. It exists so
 * the auth flow has a real destination rather than a dead end; it is not a
 * functional dashboard and should be replaced, not extended, by that spec.
 *
 * The call-history link is the one exception: Spec 004 requires the history to be
 * reachable, so it is mounted here rather than waiting for the dashboard spec.
 */
function DashboardPlaceholder({
  session,
  onOpenHistory,
}: {
  session: DashboardSession;
  onOpenHistory: () => void;
}) {
  return (
    <View style={styles.dashboard}>
      <Text style={styles.title}>¡Tu cuenta está verificada!</Text>
      {session.telnyxNumber ? (
        <>
          <Text style={styles.label}>Tu número virtual MoshiMoshi</Text>
          <Text testID="dashboard-telnyx-number" style={styles.number}>
            {session.telnyxNumber}
          </Text>
        </>
      ) : (
        <Text style={styles.label}>Sesión iniciada correctamente.</Text>
      )}

      <Pressable
        testID="dashboard-open-history-button"
        accessibilityRole="button"
        onPress={onOpenHistory}
        style={({ pressed }) => [styles.historyLink, pressed && styles.historyLinkPressed]}
      >
        <Text style={styles.historyLinkLabel}>Ver historial de llamadas</Text>
      </Pressable>

      <Text style={styles.hint}>El panel principal llegará en una especificación posterior.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  dashboard: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    backgroundColor: '#ffffff',
  },
  title: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  label: { fontSize: 14, color: '#5b6472', marginTop: 24 },
  number: {
    fontSize: 22,
    fontWeight: '600',
    marginTop: 6,
    color: '#1f6feb',
    fontFamily: 'monospace',
  },
  historyLink: { marginTop: 28, paddingVertical: 12, paddingHorizontal: 20 },
  historyLinkPressed: { opacity: 0.7 },
  historyLinkLabel: { fontSize: 15, color: '#1f6feb', fontWeight: '600' },
  hint: { fontSize: 13, color: '#8a94a6', marginTop: 24, textAlign: 'center' },
});
