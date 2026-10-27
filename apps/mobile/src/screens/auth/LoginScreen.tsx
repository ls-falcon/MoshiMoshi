import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { extractApiErrorMessage, extractApiStatus, loginAccount } from '../../api/auth';
import type { AuthenticatedSession } from '../../api/auth';
import { saveTokens } from '../../services/storage/token-storage';
import { formatCountdown } from './countdown';
import { LOCKOUT_FALLBACK_SECONDS, lockoutSecondsFromMessage } from './loginLockout';
import { validateLoginInput } from './loginValidation';
import type { LoginErrors } from './loginValidation';

/**
 * Sign-in screen (RF-15, RF-16, RF-17, RF-21). Restyled to match the
 * `figmaPrototipes` design (Tailwind via NativeWind v4); the rules, request, and
 * lockout derivation are unchanged.
 *
 * A 429 is rendered as an active Spanish countdown (RF-16). The countdown is a
 * display hint: the button stays disabled while it runs, and the server remains
 * the authority that rejects every attempt until the lock truly expires.
 */

export interface LoginScreenProps {
  onLoggedIn: (session: AuthenticatedSession) => void;
  onGoToRegister: () => void;
  /** Optional: returns to the landing screen. Hidden when omitted. */
  onBackToInitial?: () => void;
}

const SUBMIT_FALLBACK = 'No pudimos iniciar sesión. Inténtalo de nuevo.';
const HTTP_TOO_MANY_REQUESTS = 429;

export function LoginScreen({ onLoggedIn, onGoToRegister, onBackToInitial }: LoginScreenProps) {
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
        userId: response.data.userId,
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
    <KeyboardAwareScrollView
      style={{ flex: 1, backgroundColor: '#fbfaff' }}
      contentContainerStyle={{ padding: 24, paddingTop: insets.top + 16, paddingBottom: 48 }}
      keyboardShouldPersistTaps="handled"
    >
      {onBackToInitial ? (
        <Pressable
          testID="login-back-button"
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={onBackToInitial}
          className="-ml-2 mb-4 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
        >
          <Text className="text-xl text-[#373242]">←</Text>
        </Pressable>
      ) : null}

      <View className="h-16 w-16 items-center justify-center rounded-[20px] bg-brand">
        <Text className="text-2xl text-white">📞</Text>
      </View>
      <Text className="mt-6 text-[30px] font-bold text-[#171525]">Iniciar sesión</Text>
      <Text className="mb-5 mt-1.5 text-[15px] text-[#716e7d]">
        Ingresa tus credenciales para acceder a MoshiMoshi.
      </Text>

      <Text className="mb-1.5 mt-4 text-sm font-semibold text-[#4a4654]">Correo electrónico</Text>
      <TextInput
        testID="login-email-input"
        accessibilityLabel="Correo electrónico"
        className="rounded-2xl border border-[#e2dfe8] bg-white px-4 py-3 text-base text-[#24212d]"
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
        <Text testID="login-email-error" className="mt-3 text-center text-sm text-[#b42318]">
          {errors.email}
        </Text>
      ) : null}

      <Text className="mb-1.5 mt-4 text-sm font-semibold text-[#4a4654]">Contraseña</Text>
      <View className="flex-row items-center">
        <TextInput
          testID="login-password-input"
          accessibilityLabel="Contraseña"
          className="flex-1 rounded-2xl border border-[#e2dfe8] bg-white px-4 py-3 text-base text-[#24212d]"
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
          className="ml-2 rounded-2xl border border-[#e2dfe8] bg-white px-3 py-3 active:opacity-75"
        >
          <Text className="text-sm font-semibold text-[#5b49d1]">
            {showPassword ? 'Ocultar' : 'Mostrar'}
          </Text>
        </Pressable>
      </View>
      {errors.password ? (
        <Text testID="login-password-error" className="mt-3 text-center text-sm text-[#b42318]">
          {errors.password}
        </Text>
      ) : null}

      <Pressable
        testID="login-submit-button"
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting || locked }}
        disabled={submitting || locked}
        onPress={handleSubmit}
        className={`mt-7 h-[54px] items-center justify-center rounded-[17px] active:scale-[0.985] ${
          locked ? 'bg-[#b5aaf2]' : 'bg-brand'
        }`}
      >
        {submitting ? (
          <ActivityIndicator color="#ffffff" testID="login-submit-spinner" />
        ) : (
          <Text className="text-base font-semibold text-white">Iniciar sesión</Text>
        )}
      </Pressable>

      {lockoutText ? (
        <Text testID="login-lockout" className="mt-3 text-center text-sm text-[#b42318]">
          {lockoutText}
        </Text>
      ) : null}
      {submitError ? (
        <Text testID="login-error" className="mt-3 text-center text-sm text-[#b42318]">
          {submitError}
        </Text>
      ) : null}

      <Pressable
        testID="login-goto-register"
        accessibilityRole="button"
        onPress={onGoToRegister}
        className="mt-5 items-center py-2 active:opacity-75"
      >
        <Text className="text-[15px] font-semibold text-[#5b49d1]">
          ¿No tienes cuenta? Crear una
        </Text>
      </Pressable>
    </KeyboardAwareScrollView>
  );
}
