import { useState } from 'react';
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

import { extractApiErrorMessage, registerAccount } from '../../api/auth';
import type { RegistrationSession } from '../../api/auth';
import { saveSession } from '../../auth/session';
import {
  COUNTRY_OPTIONS,
  DEFAULT_COUNTRY_CODE,
  validateRegistrationInput,
} from './registerValidation';
import type { RegistrationErrors, RegistrationInput } from './registerValidation';

/**
 * Registration screen (RF-20, RF-26).
 *
 * The screen is intentionally thin: every rule lives in `registerValidation`
 * (pure and unit-tested) and every request in `api/auth`. It validates before
 * submitting, shows Spanish field errors, and hands the session straight to the
 * app through `onRegistered` — since 2026-10-05 there is no verification step,
 * so the user lands on the dashboard already signed in.
 */

export interface RegisterScreenProps {
  /**
   * Receives the session on success.
   *
   * `null` means the server answered with its generic acknowledgement because the
   * email was already registered. That is indistinguishable from success on the
   * wire, so the screen shows an explanatory message rather than signing anyone in.
   */
  onRegistered: (session: RegistrationSession | null) => void;
}

type Field = 'email' | 'password' | 'telephoneNumber';

const SUBMIT_FALLBACK = 'No pudimos completar el registro. Inténtalo de nuevo.';
const DUPLICATE_EMAIL_MESSAGE =
  'Ese correo ya está registrado. Si ya tienes una cuenta, inicia sesión.';

export function RegisterScreen({ onRegistered }: RegisterScreenProps) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [telephoneNumber, setTelephoneNumber] = useState('');
  const [errors, setErrors] = useState<RegistrationErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedCountry =
    COUNTRY_OPTIONS.find((option) => option.code === countryCode) ?? COUNTRY_OPTIONS[0];

  const currentInput = (override: Partial<RegistrationInput> = {}): RegistrationInput => ({
    email,
    password,
    countryCode,
    telephoneNumber,
    ...override,
  });

  const applyValidation = (override: Partial<RegistrationInput> = {}) => {
    const { errors: nextErrors } = validateRegistrationInput(currentInput(override));
    setErrors(nextErrors);
  };

  const handleChange = (field: Field, value: string, override: Partial<RegistrationInput>) => {
    if (field === 'email') setEmail(value);
    if (field === 'password') setPassword(value);
    if (field === 'telephoneNumber') setTelephoneNumber(value);

    // RF-20 asks for real-time validation, but shouting while the user types a
    // field for the very first time is hostile. Feedback starts once a field has
    // already failed, then updates as the value changes.
    if (errors[field]) {
      applyValidation(override);
    }
  };

  const handleSubmit = async () => {
    const result = validateRegistrationInput(currentInput());
    setErrors(result.errors);
    if (!result.valid || !result.payload) {
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await registerAccount(result.payload);

      if (response.data === null) {
        // The server withheld a session because the email is already registered.
        // It deliberately cannot say more than that, so the screen explains it and
        // points at sign-in rather than silently appearing to succeed.
        setSubmitError(DUPLICATE_EMAIL_MESSAGE);
        return;
      }

      await saveSession({
        accessToken: response.data.accessToken,
        refreshToken: response.data.refreshToken,
      });
      onRegistered(response.data);
    } catch (error) {
      setSubmitError(extractApiErrorMessage(error, SUBMIT_FALLBACK));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 24 }]}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Crear cuenta</Text>
      <Text style={styles.subtitle}>
        Ingresa tus datos para crear tu cuenta y recibir tu número virtual.
      </Text>

      <Text style={styles.label}>Correo electrónico</Text>
      <TextInput
        testID="register-email-input"
        accessibilityLabel="Correo electrónico"
        style={styles.input}
        value={email}
        onChangeText={(value) => handleChange('email', value, { email: value })}
        onBlur={() => applyValidation({ email })}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        textContentType="emailAddress"
        placeholder="tucorreo@ejemplo.com"
        placeholderTextColor="#9aa4b2"
      />
      {errors.email ? (
        <Text testID="register-email-error" style={styles.error}>
          {errors.email}
        </Text>
      ) : null}

      <Text style={styles.label}>Contraseña</Text>
      <TextInput
        testID="register-password-input"
        accessibilityLabel="Contraseña"
        style={styles.input}
        value={password}
        onChangeText={(value) => handleChange('password', value, { password: value })}
        onBlur={() => applyValidation({ password })}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        placeholder="Mínimo 8 caracteres"
        placeholderTextColor="#9aa4b2"
      />
      {errors.password ? (
        <Text testID="register-password-error" style={styles.error}>
          {errors.password}
        </Text>
      ) : null}

      <Text style={styles.label}>Número de teléfono</Text>
      <View style={styles.countryRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {COUNTRY_OPTIONS.map((option) => {
            const selected = option.code === countryCode;
            return (
              <Pressable
                key={option.code}
                testID={`register-country-${option.code}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  setCountryCode(option.code);
                  if (errors.telephoneNumber) {
                    applyValidation({ countryCode: option.code });
                  }
                }}
                style={({ pressed }) => [
                  styles.chip,
                  selected && styles.chipSelected,
                  pressed && styles.chipPressed,
                ]}
              >
                <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]}>
                  {option.code} +{option.callingCode}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <View style={styles.phoneRow}>
        <Text style={styles.phonePrefix}>+{selectedCountry.callingCode}</Text>
        <TextInput
          testID="register-phone-input"
          accessibilityLabel="Número de teléfono nacional"
          style={[styles.input, styles.phoneInput]}
          value={telephoneNumber}
          onChangeText={(value) =>
            handleChange('telephoneNumber', value, { telephoneNumber: value })
          }
          onBlur={() => applyValidation({ telephoneNumber })}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          placeholder="999999999"
          placeholderTextColor="#9aa4b2"
        />
      </View>
      <Text style={styles.hint}>
        Ingresa tu número nacional; se convertirá a formato internacional.
      </Text>
      {errors.telephoneNumber ? (
        <Text testID="register-phone-error" style={styles.error}>
          {errors.telephoneNumber}
        </Text>
      ) : null}

      <Pressable
        testID="register-submit-button"
        accessibilityRole="button"
        accessibilityState={{ disabled: submitting }}
        disabled={submitting}
        onPress={handleSubmit}
        style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
      >
        {submitting ? (
          <ActivityIndicator color="#ffffff" testID="register-submit-spinner" />
        ) : (
          <Text style={styles.buttonLabel}>Crear cuenta</Text>
        )}
      </Pressable>

      {submitError ? (
        <Text testID="register-submit-error" style={styles.submitError}>
          {submitError}
        </Text>
      ) : null}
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
  countryRow: { marginBottom: 10 },
  chip: {
    borderWidth: 1,
    borderColor: '#d0d7de',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 8,
    backgroundColor: '#f6f8fa',
  },
  chipSelected: { borderColor: '#1f6feb', backgroundColor: '#e6f0ff' },
  chipPressed: { opacity: 0.7 },
  chipLabel: { fontSize: 13, color: '#5b6472', fontWeight: '600' },
  chipLabelSelected: { color: '#1f6feb' },
  phoneRow: { flexDirection: 'row', alignItems: 'center' },
  phonePrefix: {
    fontSize: 16,
    fontWeight: '600',
    color: '#5b6472',
    marginRight: 8,
    minWidth: 44,
  },
  phoneInput: { flex: 1 },
  hint: { fontSize: 12, color: '#8a94a6', marginTop: 6 },
  error: { fontSize: 13, color: '#b42318', marginTop: 6 },
  button: {
    marginTop: 28,
    paddingVertical: 15,
    borderRadius: 10,
    backgroundColor: '#1f6feb',
    alignItems: 'center',
  },
  buttonPressed: { opacity: 0.75 },
  buttonLabel: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  submitError: { fontSize: 14, color: '#b42318', marginTop: 16, textAlign: 'center' },
});
