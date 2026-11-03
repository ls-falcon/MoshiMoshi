import { useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PhoneCall } from 'lucide-react-native';
import type { UserProfile } from '@moshimoshi/shared';

import { extractApiErrorMessage } from '../../api/auth';
import { updateUserProfile } from '../../api/user';
import { Text } from '../../components/AppText';
import { TextInput } from '../../components/AppTextInput';

export interface UserProfileScreenProps {
  accessToken?: string;
  firstName?: string;
  lastName?: string;
  telnyxNumber?: string | null;
  /** Receives the stored profile after a successful save, so the cache re-primes. */
  onProfileUpdated?: (profile: UserProfile) => void;
  /** Spec 013: ends the session and returns to the initial screen. */
  onSignOut?: () => void;
}

const SAVE_FALLBACK = 'No pudimos guardar tus cambios. Inténtalo de nuevo.';
const SAVE_SUCCESS = 'Cambios guardados';
const SAVE_LABEL = 'Guardar cambios';
const SIGN_OUT_LABEL = 'Cerrar sesión';
const SIGN_OUT_TITLE = '¿Cerrar sesión?';
const SIGN_OUT_MESSAGE = 'Tendrás que iniciar sesión de nuevo para volver a usar la app.';
const SIGN_OUT_CANCEL = 'Cancelar';

/**
 * Tab > user profile. Restyled to match `figmaPrototipes`. Shows the assigned
 * Telnyx virtual number (read-only; routing is server-owned) and the account's
 * first and last name, which are editable and persisted server-side (Spec 011).
 * A confirmed sign-out control (Spec 013) ends the session via `onSignOut`.
 */
export function UserProfileScreen({
  accessToken,
  firstName,
  lastName,
  telnyxNumber,
  onProfileUpdated,
  onSignOut,
}: UserProfileScreenProps) {
  const insets = useSafeAreaInsets();
  const [name, setName] = useState(firstName ?? '');
  const [lastNameValue, setLastNameValue] = useState(lastName ?? '');
  const [syncedNames, setSyncedNames] = useState({ firstName, lastName });

  // The profile is cache-first then refreshed from the network, and a save
  // updates the stored profile, so the props can change after mount.
  // Resynchronise the editable fields during render (React's "adjusting state
  // when a prop changes" pattern) rather than in an effect, so no cascading
  // render is triggered.
  if (syncedNames.firstName !== firstName || syncedNames.lastName !== lastName) {
    setSyncedNames({ firstName, lastName });
    if (syncedNames.firstName !== firstName) {
      setName(firstName ?? '');
    }
    if (syncedNames.lastName !== lastName) {
      setLastNameValue(lastName ?? '');
    }
  }

  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Spec 013: the confirmation dialog and the once-only guard for a confirmed
  // sign-out (RF-2, RF-8). The dialog leaves the session and screen untouched
  // until a choice is made (RF-10); cancel changes nothing (RF-3).
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const signOutStarted = useRef(false);

  const handleConfirmSignOut = () => {
    if (signOutStarted.current) {
      return;
    }
    signOutStarted.current = true;
    setSigningOut(true);
    onSignOut?.();
  };

  const handleCancelSignOut = () => {
    signOutStarted.current = false;
    setSigningOut(false);
    setConfirmingSignOut(false);
  };

  const handleSave = async () => {
    const trimmedName = name.trim();
    const trimmedLastName = lastNameValue.trim();

    if (trimmedName.length === 0 || trimmedLastName.length === 0) {
      setError('El nombre y los apellidos son requeridos');
      setSaved(false);
      return;
    }
    if (trimmedName.length > 50 || trimmedLastName.length > 50) {
      setError('El nombre y los apellidos no pueden tener más de 50 caracteres');
      setSaved(false);
      return;
    }
    if (!accessToken) {
      setError(SAVE_FALLBACK);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const profile = await updateUserProfile(accessToken, {
        firstName: trimmedName,
        lastName: trimmedLastName,
      });
      setName(profile.firstName);
      setLastNameValue(profile.lastName);
      setSaved(true);
      onProfileUpdated?.(profile);
    } catch (caught) {
      setSaved(false);
      setError(extractApiErrorMessage(caught, SAVE_FALLBACK));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View
      className="flex-1 bg-canvas"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <ScrollView className="px-5 pt-5" contentContainerStyle={{ paddingBottom: 32 }}>
        <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
          TU CUENTA
        </Text>
        <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-ink">
          Perfil de usuario
        </Text>

        <View className="mt-4 overflow-hidden rounded-panel bg-brand p-5">
          <View className="flex-row items-center gap-3">
            <View className="h-11 w-11 items-center justify-center rounded-icon bg-white/15">
              <PhoneCall size={20} color="#ffffff" strokeWidth={2.2} />
            </View>
            <View className="flex-1">
              <Text className="text-xs text-white">Número virtual asignado</Text>
              <Text
                testID="profile-virtual-number"
                className="mt-1 text-xl font-semibold tracking-[-0.02em] text-white"
              >
                {telnyxNumber ?? 'Número pendiente'}
              </Text>
            </View>
          </View>
        </View>

        <View className="mt-7">
          <Text className="text-sm font-semibold text-body">Nombre</Text>
          <View className="mt-2 h-14 justify-center rounded-input border border-line-strong bg-card px-4">
            <TextInput
              testID="profile-name-input"
              accessibilityLabel="Nombre"
              className="text-ink"
              value={name}
              onChangeText={(value) => {
                setName(value);
                setSaved(false);
              }}
              placeholder="Tu nombre"
              placeholderTextColor="#6f6a7a"
            />
          </View>
        </View>

        <View className="mt-5">
          <Text className="text-sm font-semibold text-body">Apellidos</Text>
          <View className="mt-2 h-14 justify-center rounded-input border border-line-strong bg-card px-4">
            <TextInput
              testID="profile-lastname-input"
              accessibilityLabel="Apellidos"
              className="text-ink"
              value={lastNameValue}
              onChangeText={(value) => {
                setLastNameValue(value);
                setSaved(false);
              }}
              placeholder="Tus apellidos"
              placeholderTextColor="#6f6a7a"
            />
          </View>
        </View>

        <Pressable
          testID="profile-save-button"
          accessibilityRole="button"
          accessibilityState={{ disabled: saving }}
          disabled={saving}
          onPress={handleSave}
          className={`mt-7 h-[54px] items-center justify-center rounded-button active:scale-[0.985] ${
            saving ? 'bg-brand-soft' : 'bg-brand'
          }`}
        >
          {saving ? (
            <ActivityIndicator color="#6452dd" testID="profile-save-spinner" />
          ) : (
            <Text className="text-[15px] font-semibold text-white">
              {saved ? SAVE_SUCCESS : SAVE_LABEL}
            </Text>
          )}
        </Pressable>

        {error ? (
          <Text testID="profile-save-error" className="mt-4 text-center text-sm text-danger">
            {error}
          </Text>
        ) : null}

        <View className="mt-6 border-t border-line pt-5">
          <Text className="text-xs font-semibold tracking-[0.12em] text-muted">OTROS</Text>
          <Pressable
            testID="profile-signout-button"
            accessibilityRole="button"
            accessibilityLabel={SIGN_OUT_LABEL}
            onPress={() => setConfirmingSignOut(true)}
            className="mt-3 h-[54px] items-center justify-center rounded-button bg-danger-soft active:scale-[0.985]"
          >
            <Text className="text-[15px] font-semibold text-danger">{SIGN_OUT_LABEL}</Text>
          </Pressable>
        </View>
      </ScrollView>

      <Modal
        visible={confirmingSignOut}
        transparent
        animationType="fade"
        onRequestClose={handleCancelSignOut}
        accessibilityViewIsModal
      >
        <View className="flex-1 items-center justify-center bg-ink/50 px-8">
          <View testID="signout-dialog" className="w-full rounded-panel bg-card p-6">
            <Text className="text-lg font-semibold text-ink">{SIGN_OUT_TITLE}</Text>
            <Text className="mt-2 text-sm text-secondary">{SIGN_OUT_MESSAGE}</Text>

            <Pressable
              testID="signout-cancel"
              accessibilityRole="button"
              accessibilityState={{ disabled: signingOut }}
              disabled={signingOut}
              onPress={handleCancelSignOut}
              className="mt-6 h-[50px] items-center justify-center rounded-input bg-brand-soft active:opacity-80"
            >
              <Text className="text-[15px] font-semibold text-brand-deep">{SIGN_OUT_CANCEL}</Text>
            </Pressable>

            <Pressable
              testID="signout-confirm"
              accessibilityRole="button"
              accessibilityState={{ disabled: signingOut }}
              disabled={signingOut}
              onPress={handleConfirmSignOut}
              className={`mt-3 h-[50px] items-center justify-center rounded-input active:opacity-90 ${
                signingOut ? 'bg-danger opacity-60' : 'bg-danger'
              }`}
            >
              <Text className="text-[15px] font-semibold text-white">{SIGN_OUT_LABEL}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}
