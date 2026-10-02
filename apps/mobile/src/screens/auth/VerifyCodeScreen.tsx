import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from 'react-native';

import {
  extractApiErrorMessage,
  resendVerificationCode,
  verifyPhoneCode,
} from '../../api/auth';
import type { VerifiedSession } from '../../api/auth';
import { saveSession } from '../../auth/session';
import { CODE_VALIDITY_SECONDS, formatCountdown, secondsRemaining } from './countdown';

/**
 * Phone verification screen (RF-21, RF-22, RF-26).
 *
 * A single six-digit field doubles as the PIN entry and, because it sanitizes
 * whatever is pasted, as the paste target: `onChangeText` keeps only digits and
 * truncates to six. On success the session is written to secure storage and the
 * navigator is told to leave the auth flow.
 */

export interface VerifyCodeScreenProps {
  email: string;
  telephoneNumber: string;
  onVerified: (session: VerifiedSession) => void;
  onChangeNumber: () => void;
}

const CODE_LENGTH = 6;
const VERIFY_FALLBACK = 'No pudimos verificar el código. Inténtalo de nuevo.';
const RESEND_FALLBACK =
  'No pudimos reenviar el código. Espera unos minutos e inténtalo de nuevo.';
const INCOMPLETE_CODE_MESSAGE = 'Ingresa los 6 dígitos del código.';
const RESENT_NOTICE = 'Te enviamos un nuevo código por SMS.';

export function VerifyCodeScreen({
  email,
  telephoneNumber,
  onVerified,
  onChangeNumber,
}: VerifyCodeScreenProps) {
  const [code, setCode] = useState('');
  const [deadline, setDeadline] = useState(() => Date.now() + CODE_VALIDITY_SECONDS * 1000);
  const [remainingSeconds, setRemainingSeconds] = useState(CODE_VALIDITY_SECONDS);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const inputRef = useRef<TextInput>(null);

  useEffect(() => {
    const tick = () => setRemainingSeconds(secondsRemaining(deadline, Date.now()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline]);

  const restartCountdown = () => {
    setDeadline(Date.now() + CODE_VALIDITY_SECONDS * 1000);
    setRemainingSeconds(CODE_VALIDITY_SECONDS);
  };

  const handleCodeChange = (value: string) => {
    setCode(value.replace(/\D/g, '').slice(0, CODE_LENGTH));
  };

  const handleSubmit = async () => {
    if (code.length !== CODE_LENGTH) {
      setVerifyError(INCOMPLETE_CODE_MESSAGE);
      return;
    }

    setSubmitting(true);
    setVerifyError(null);
    try {
      const result = await verifyPhoneCode({ email, code });
      // RF-22: persist before navigating so a cold start still finds a session.
      await saveSession({
        accessToken: result.data.accessToken,
        refreshToken: result.data.refreshToken,
      });
      onVerified(result.data);
    } catch (error) {
      setVerifyError(extractApiErrorMessage(error, VERIFY_FALLBACK));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    setResending(true);
    setResendError(null);
    setResendNotice(null);
    try {
      await resendVerificationCode(email);
      setCode('');
      setResendNotice(RESENT_NOTICE);
      restartCountdown();
      inputRef.current?.focus();
    } catch (error) {
      // A 429 from the rolling window (RF-14) surfaces here in Spanish rather
      // than crashing the screen; the button stays available for a later try.
      setResendError(extractApiErrorMessage(error, RESEND_FALLBACK));
    } finally {
      setResending(false);
    }
  };

  const codeComplete = code.length === CODE_LENGTH;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Verifica tu número</Text>
      <Text style={styles.subtitle}>Enviamos un código de 6 dígitos a {telephoneNumber}.</Text>

      <TextInput
        ref={inputRef}
        testID="verify-code-input"
        accessibilityLabel="Código de verificación"
        style={styles.codeInput}
        value={code}
        onChangeText={handleCodeChange}
        keyboardType="number-pad"
        maxLength={CODE_LENGTH}
        autoFocus
        textContentType="oneTimeCode"
        placeholder="000000"
        placeholderTextColor="#c4ccd6"
      />

      <Text testID="verify-countdown" style={styles.countdown}>
        {remainingSeconds > 0
          ? `El código vence en ${formatCountdown(remainingSeconds)}`
          : 'El código expiró. Solicita uno nuevo.'}
      </Text>

      {verifyError ? (
        <Text testID="verify-error" style={styles.error}>
          {verifyError}
        </Text>
      ) : null}

      <Pressable
        testID="verify-submit-button"
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting || !codeComplete }}
        disabled={submitting}
        onPress={handleSubmit}
        style={({ pressed }) => [
          styles.button,
          !codeComplete && styles.buttonMuted,
          pressed && styles.buttonPressed,
        ]}
      >
        {submitting ? (
          <ActivityIndicator color="#ffffff" testID="verify-submit-spinner" />
        ) : (
          <Text style={styles.buttonLabel}>Verificar</Text>
        )}
      </Pressable>

      <Pressable
        testID="verify-resend-button"
        accessibilityRole="button"
        accessibilityState={{ disabled: resending }}
        disabled={resending}
        onPress={handleResend}
        style={({ pressed }) => [styles.linkButton, pressed && styles.buttonPressed]}
      >
        {resending ? (
          <ActivityIndicator color="#1f6feb" testID="verify-resend-spinner" />
        ) : (
          <Text style={styles.link}>Reenviar código</Text>
        )}
      </Pressable>

      {resendNotice ? (
        <Text testID="verify-resend-notice" style={styles.notice}>
          {resendNotice}
        </Text>
      ) : null}
      {resendError ? (
        <Text testID="verify-resend-error" style={styles.error}>
          {resendError}
        </Text>
      ) : null}

      <Pressable
        testID="verify-change-number-button"
        accessibilityRole="button"
        onPress={onChangeNumber}
        style={({ pressed }) => [styles.linkButton, pressed && styles.buttonPressed]}
      >
        <Text style={styles.link}>Cambiar número</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffffff' },
  content: { padding: 24, paddingBottom: 48 },
  title: { fontSize: 28, fontWeight: '700' },
  subtitle: { fontSize: 15, color: '#5b6472', marginTop: 6, marginBottom: 24 },
  codeInput: {
    borderWidth: 1,
    borderColor: '#d0d7de',
    borderRadius: 10,
    paddingVertical: 14,
    fontSize: 28,
    textAlign: 'center',
    letterSpacing: 10,
    color: '#11181c',
  },
  countdown: { fontSize: 14, color: '#5b6472', marginTop: 12, textAlign: 'center' },
  error: { fontSize: 14, color: '#b42318', marginTop: 12, textAlign: 'center' },
  notice: { fontSize: 14, color: '#1a7f37', marginTop: 12, textAlign: 'center' },
  button: {
    marginTop: 24,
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
