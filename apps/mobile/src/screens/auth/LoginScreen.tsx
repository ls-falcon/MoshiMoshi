import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { extractApiErrorMessage, extractApiStatus, loginAccount } from '../../api/auth';
import type { AuthenticatedSession } from '../../api/auth';
import { saveTokens } from '../../services/storage/token-storage';
import { formatCountdown } from './countdown';
import { LOCKOUT_FALLBACK_SECONDS, lockoutSecondsFromMessage } from './loginLockout';
import { validateLoginInput } from './loginValidation';
import type { LoginErrors } from './loginValidation';

/**
 * Sign-in screen (RF-15, RF-16, RF-17, RF-21).
 *
 * Rules live in `loginValidation` (pure), the request in `api/auth`, and the
 * lockout countdown derivation in `loginLockout` (pure). On success the rotating
 * pair is written to hardware-backed storage (RF-22) before the navigator is told
 * to leave the auth flow (RF-17).
 *
 * A 429 is rendered as an active Spanish countdown (RF-16). The countdown is a
 * display hint: the button stays disabled while it runs, and the server remains
 * the authority that rejects every attempt until the lock truly expires.
 */

export interface LoginScreenProps {
  onLoggedIn: (session: AuthenticatedSession) => void;
  onGoToRegister: () => void;
}

const SUBMIT_FALLBACK = 'No pudimos iniciar sesión. Inténtalo de nuevo.';
const HTTP_TOO_MANY_REQUESTS = 429;

export function LoginScreen({ onLoggedIn, onGoToRegister }: LoginScreenProps) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<LoginErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lockoutDeadline, setLockoutDeadline] = useState<number | null>(null);
  const [lockoutRemaining, setLockoutRemaining] = useState(0);

  useEffect(() => {
    if (lockoutDeadline === null) {
      return;
    }

    const tick = () =>
      setLockoutRemaining(Math.max(0, Math.ceil((lockoutDeadline - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [lockoutDeadline]);

  const applyValidation = (override: Partial<{ email: string; password: string }> = {}) => {
    const { errors: nextErrors } = validateLoginInput({ email, password, ...override });
    setErrors(nextErrors);
  };

  const handleSubmit = async () => {
    const result = validateLoginInput({ email, password });
    setErrors(result.errors);
    if (!result.valid || !result.payload) {
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await loginAccount(result.payload);
      // RF-17/RF-22: persist before navigating so a cold start finds a session.
      await saveTokens({
        accessToken: response.data.accessToken,
        refreshToken: response.data.refreshToken,
      });
      onLoggedIn(response.data);
    } catch (error) {
      const message = extractApiErrorMessage(error, SUBMIT_FALLBACK);
      if (extractApiStatus(error) === HTTP_TOO_MANY_REQUESTS) {
        const seconds = lockoutSecondsFromMessage(message) ?? LOCKOUT_FALLBACK_SECONDS;
        setLockoutDeadline(Date.now() + seconds * 1000);
      } else {
        setSubmitError(message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const locked = lockoutRemaining > 0;
  const lockoutText = locked
    ? `Demasiados intentos fallidos. Podrás intentarlo de nuevo en ${formatCountdown(
        lockoutRemaining,
      )}.`
    : null;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 24 }]}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Iniciar sesión</Text>
      <Text style={styles.subtitle}>Ingresa tus credenciales para acceder a MoshiMoshi.</Text>

      <Text style={styles.label}>Correo electrónico</Text>
      <TextInput
        testID="login-email-input"
        accessibilityLabel="Correo electrónico"
        style={styles.input}
        value={email}
        onChangeText={setEmail}
        onBlur={() => {
          if (errors.email) applyValidation();
        }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        textContentType="emailAddress"
        placeholder="tucorreo@ejemplo.com"
        placeholderTextColor="#9aa4b2"
      />
      {errors.email ? (
        <Text testID="login-email-error" style={styles.error}>
          {errors.email}
        </Text>
      ) : null}

      <Text style={styles.label}>Contraseña</Text>
      <View style={styles.passwordRow}>
        <TextInput
          testID="login-password-input"
          accessibilityLabel="Contraseña"
          style={[styles.input, styles.passwordInput]}
          value={password}
          onChangeText={setPassword}
          onBlur={() => {
            if (errors.password) applyValidation();
          }}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry={!showPassword}
          placeholder="Tu contraseña"
          placeholderTextColor="#9aa4b2"
        />
        <Pressable
          testID="login-password-toggle"
          accessibilityRole="button"
          accessibilityLabel={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
          onPress={() => setShowPassword((visible) => !visible)}
          style={({ pressed }) => [styles.toggle, pressed && styles.buttonPressed]}
        >
          <Text style={styles.toggleLabel}>{showPassword ? 'Ocultar' : 'Mostrar'}</Text>
        </Pressable>
      </View>
      {errors.password ? (
        <Text testID="login-password-error" style={styles.error}>
          {errors.password}
        </Text>
      ) : null}

      <Pressable
        testID="login-submit-button"
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting || locked }}
        disabled={submitting || locked}
        onPress={handleSubmit}
        style={({ pressed }) => [
          styles.button,
          locked && styles.buttonMuted,
          pressed && styles.buttonPressed,
        ]}
      >
        {submitting ? (
          <ActivityIndicator color="#ffffff" testID="login-submit-spinner" />
        ) : (
          <Text style={styles.buttonLabel}>Iniciar sesión</Text>
        )}
      </Pressable>

      {lockoutText ? (
        <Text testID="login-lockout" style={styles.error}>
          {lockoutText}
        </Text>
      ) : null}
      {submitError ? (
        <Text testID="login-error" style={styles.error}>
          {submitError}
        </Text>
      ) : null}

      <Pressable
        testID="login-goto-register"
        accessibilityRole="button"
        onPress={onGoToRegister}
        style={({ pressed }) => [styles.linkButton, pressed && styles.buttonPressed]}
      >
        <Text style={styles.link}>¿No tienes cuenta? Crear una</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffffff' },
  content: { padding: 24, paddingBottom: 48 },
  title: { fontSize: 28, fontWeight: '700' },
  subtitle: { fontSize: 15, color: '#5b6472', marginTop: 6, marginBottom: 20 },
  label: { fontSize: 14, fontWeight: '600', marginTop: 16, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#d0d7de',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: '#11181c',
  },
  passwordRow: { flexDirection: 'row', alignItems: 'center' },
  passwordInput: { flex: 1 },
  toggle: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginLeft: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#d0d7de',
  },
  toggleLabel: { fontSize: 14, color: '#1f6feb', fontWeight: '600' },
  error: { fontSize: 14, color: '#b42318', marginTop: 12, textAlign: 'center' },
  button: {
    marginTop: 28,
    paddingVertical: 15,
    borderRadius: 10,
    backgroundColor: '#1f6feb',
    alignItems: 'center',
  },
  buttonMuted: { backgroundColor: '#9dbbf2' },
  buttonPressed: { opacity: 0.75 },
  buttonLabel: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  linkButton: { marginTop: 20, alignItems: 'center', paddingVertical: 8 },
  link: { fontSize: 15, color: '#1f6feb', fontWeight: '600' },
});
