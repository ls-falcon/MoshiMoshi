import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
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
 * Registration screen (RF-20, RF-26). Restyled to match `figmaPrototipes` with
 * Tailwind via NativeWind v4.
 *
 * The screen is intentionally thin: every rule lives in `registerValidation`
 * (pure and unit-tested) and every request in `api/auth`. It validates before
 * submitting, shows Spanish field errors, and hands the session straight to the
 * app through `onRegistered` (no verification step).
 */

export interface RegisterScreenProps {
  /**
   * Receives the session on success. `null` means the server answered with its
   * generic acknowledgement because the email was already registered.
   */
  onRegistered: (session: RegistrationSession | null) => void;
  onBackToInitial?: () => void;
}

type Field = 'email' | 'firstName' | 'lastName' | 'password' | 'telephoneNumber';

const SUBMIT_FALLBACK = 'No pudimos completar el registro. Inténtalo de nuevo.';
const DUPLICATE_ACCOUNT_MESSAGE =
  'Ese correo o número ya está registrado. Si ya tienes una cuenta, inicia sesión.';

export function RegisterScreen({ onRegistered, onBackToInitial }: RegisterScreenProps) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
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
    firstName,
    lastName,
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
    if (field === 'firstName') setFirstName(value);
    if (field === 'lastName') setLastName(value);
    if (field === 'password') setPassword(value);
    if (field === 'telephoneNumber') setTelephoneNumber(value);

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
        setSubmitError(DUPLICATE_ACCOUNT_MESSAGE);
        return;
      }

      await saveSession({
        userId: response.data.user.userId,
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
    <View
      className="flex-1 bg-[#fbfaff]"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <KeyboardAwareScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: 24,
          paddingTop: 20,
          paddingBottom: 32,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {onBackToInitial ? (
          <Pressable
            accessibilityRole="button"
            aria-label="Volver"
            onPress={onBackToInitial}
            className="-ml-2 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
          >
            <Text className="text-xl text-[#373242]">←</Text>
          </Pressable>
        ) : null}

        <View className="mt-8">
          <View className="h-16 w-16 items-center justify-center rounded-[20px] bg-brand">
            <Text className="text-2xl text-white">📞</Text>
          </View>
          <Text className="mt-6 text-[32px] font-semibold tracking-[-0.04em] text-[#171525]">
            Crear cuenta
          </Text>
          <Text className="mt-2 text-[15px] leading-6 text-[#716e7d]">
            Ingresa tus datos para crear tu cuenta y recibir tu número virtual.
          </Text>
        </View>

        <View className="mt-8">
          <Text className="text-[13px] font-semibold text-[#4a4654]">Nombre</Text>
          <View className="mt-2 flex-row items-center gap-3 rounded-2xl border border-[#e2dfe8] bg-white px-4">
            <Text className="text-lg text-[#8a8695]">🙍</Text>
            <TextInput
              testID="register-firstname-input"
              accessibilityLabel="Nombre"
              className="h-14 flex-1 text-[#24212d]"
              value={firstName}
              onChangeText={(value) => handleChange('firstName', value, { firstName: value })}
              onBlur={() => applyValidation({ firstName })}
              autoCorrect={false}
              textContentType="givenName"
              placeholder="Tu nombre"
              placeholderTextColor="#aaa6b3"
            />
          </View>
          {errors.firstName ? (
            <Text testID="register-firstname-error" className="mt-1 text-xs text-[#b42318]">
              {errors.firstName}
            </Text>
          ) : null}

          <Text className="mt-5 text-[13px] font-semibold text-[#4a4654]">Apellidos</Text>
          <View className="mt-2 flex-row items-center gap-3 rounded-2xl border border-[#e2dfe8] bg-white px-4">
            <Text className="text-lg text-[#8a8695]">🙍</Text>
            <TextInput
              testID="register-lastname-input"
              accessibilityLabel="Apellidos"
              className="h-14 flex-1 text-[#24212d]"
              value={lastName}
              onChangeText={(value) => handleChange('lastName', value, { lastName: value })}
              onBlur={() => applyValidation({ lastName })}
              autoCorrect={false}
              textContentType="familyName"
              placeholder="Tus apellidos"
              placeholderTextColor="#aaa6b3"
            />
          </View>
          {errors.lastName ? (
            <Text testID="register-lastname-error" className="mt-1 text-xs text-[#b42318]">
              {errors.lastName}
            </Text>
          ) : null}

          <Text className="mt-5 text-[13px] font-semibold text-[#4a4654]">Correo electrónico</Text>
          <View className="mt-2 flex-row items-center gap-3 rounded-2xl border border-[#e2dfe8] bg-white px-4">
            <Text className="text-lg text-[#8a8695]">👤</Text>
            <TextInput
              testID="register-email-input"
              accessibilityLabel="Correo electrónico"
              className="h-14 flex-1 text-[#24212d]"
              value={email}
              onChangeText={(value) => handleChange('email', value, { email: value })}
              onBlur={() => applyValidation({ email })}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              placeholder="tucorreo@ejemplo.com"
              placeholderTextColor="#aaa6b3"
            />
          </View>
          {errors.email ? (
            <Text testID="register-email-error" className="mt-1 text-xs text-[#b42318]">
              {errors.email}
            </Text>
          ) : null}

          <Text className="mt-5 text-[13px] font-semibold text-[#4a4654]">Contraseña</Text>
          <View className="mt-2 flex-row items-center gap-3 rounded-2xl border border-[#e2dfe8] bg-white px-4">
            <Text className="text-lg text-[#8a8695]">🔒</Text>
            <TextInput
              testID="register-password-input"
              accessibilityLabel="Contraseña"
              className="h-14 flex-1 text-[#24212d]"
              value={password}
              onChangeText={(value) => handleChange('password', value, { password: value })}
              onBlur={() => applyValidation({ password })}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              placeholder="Mínimo 8 caracteres"
              placeholderTextColor="#aaa6b3"
            />
          </View>
          {errors.password ? (
            <Text testID="register-password-error" className="mt-1 text-xs text-[#b42318]">
              {errors.password}
            </Text>
          ) : null}

          <Text className="mt-5 text-[13px] font-semibold text-[#4a4654]">
            Número de teléfono
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            className="mt-2"
          >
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
                  className={`mr-2 rounded-full border px-3 py-1.5 ${
                    selected
                      ? 'border-brand bg-brand-soft'
                      : 'border-[#dedbe7] bg-[#f6f8fa]'
                  }`}
                >
                  <Text
                    className={`text-[13px] font-semibold ${
                      selected ? 'text-brand' : 'text-[#5b6472]'
                    }`}
                  >
                    {option.code} +{option.callingCode}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View className="mt-2 flex-row items-center gap-3 rounded-2xl border border-[#e2dfe8] bg-white px-4">
            <Text className="text-base font-semibold text-[#5b6472]">
              +{selectedCountry.callingCode}
            </Text>
            <TextInput
              testID="register-phone-input"
              accessibilityLabel="Número de teléfono nacional"
              className="h-14 flex-1 text-[#24212d]"
              value={telephoneNumber}
              onChangeText={(value) =>
                handleChange('telephoneNumber', value, { telephoneNumber: value })
              }
              onBlur={() => applyValidation({ telephoneNumber })}
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              placeholder="999999999"
              placeholderTextColor="#aaa6b3"
            />
          </View>
          <Text className="mt-2 text-xs text-[#8a94a6]">
            Ingresa tu número nacional; se convertirá a formato internacional.
          </Text>
          {errors.telephoneNumber ? (
            <Text testID="register-phone-error" className="mt-1 text-xs text-[#b42318]">
              {errors.telephoneNumber}
            </Text>
          ) : null}
        </View>

        <Pressable
          testID="register-submit-button"
          accessibilityRole="button"
          accessibilityState={{ disabled: submitting }}
          disabled={submitting}
          onPress={handleSubmit}
          className={`mt-7 h-[54px] items-center justify-center rounded-[17px] active:scale-[0.985] ${
            submitting ? 'bg-[#b5aaf2]' : 'bg-brand'
          }`}
        >
          {submitting ? (
            <ActivityIndicator color="#ffffff" testID="register-submit-spinner" />
          ) : (
            <Text className="text-[15px] font-semibold text-white">Crear cuenta</Text>
          )}
        </Pressable>

        {submitError ? (
          <Text testID="register-submit-error" className="mt-4 text-center text-sm text-[#b42318]">
            {submitError}
          </Text>
        ) : null}
      </KeyboardAwareScrollView>
    </View>
  );
}
