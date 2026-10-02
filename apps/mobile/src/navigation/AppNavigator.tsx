import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { AuthenticatedSession } from '../api/auth';
import { LoginScreen } from '../screens/auth/LoginScreen';
import { RegisterScreen } from '../screens/auth/RegisterScreen';
import type { RegistrationSuccess } from '../screens/auth/RegisterScreen';
import { VerifyCodeScreen } from '../screens/auth/VerifyCodeScreen';

/**
 * Minimal state-based auth flow (no navigation dependency, per the mobile stack
 * in AGENTS.md §3). Each route is a plain screen with typed callbacks, so the
 * screens stay independent of how they are mounted.
 */

/** A signed-in session plus the virtual number when verification produced it. */
type DashboardSession = AuthenticatedSession & { telnyxNumber?: string };

type Route =
  | { name: 'login' }
  | { name: 'register' }
  | { name: 'verify'; registration: RegistrationSuccess }
  | { name: 'dashboard'; session: DashboardSession };

export function AppNavigator() {
  const [route, setRoute] = useState<Route>({ name: 'login' });

  if (route.name === 'register') {
    return (
      <RegisterScreen onRegistered={(registration) => setRoute({ name: 'verify', registration })} />
    );
  }

  if (route.name === 'verify') {
    return (
      <VerifyCodeScreen
        email={route.registration.email}
        telephoneNumber={route.registration.telephoneNumber}
        onVerified={(session) =>
          setRoute({
            name: 'dashboard',
            session: {
              accessToken: session.accessToken,
              refreshToken: session.refreshToken,
              telnyxNumber: session.user.telnyxNumber,
            },
          })
        }
        onChangeNumber={() => setRoute({ name: 'register' })}
      />
    );
  }

  if (route.name === 'dashboard') {
    return <DashboardPlaceholder session={route.session} />;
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
 */
function DashboardPlaceholder({ session }: { session: DashboardSession }) {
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
  hint: { fontSize: 13, color: '#8a94a6', marginTop: 24, textAlign: 'center' },
});
