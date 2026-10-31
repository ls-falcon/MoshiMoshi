import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AVAILABILITY_PROFILES, PROFILE_LABELS } from '@moshimoshi/shared';
import type { AvailabilityProfile } from '@moshimoshi/shared';

import { fetchProfile, saveProfile } from '../../api/profile';

export interface UserStatusScreenProps {
  accessToken: string;
  onBack?: () => void;
}

const SAVE_ERROR = 'No pudimos guardar el perfil. Seguimos intentando.';

/**
 * Spec 022: the availability profile selector.
 *
 * The three options are read from the shared contract, so the labels cannot drift
 * from the labels the API and the assistant use. The screen is optimistic: the
 * selection is shown at once and a failed save says so, because the cloud copy is
 * what actually changes routing (RF-12, RF-13).
 */
export function UserStatusScreen({ accessToken, onBack }: UserStatusScreenProps) {
  const insets = useSafeAreaInsets();
  const [profile, setProfile] = useState<AvailabilityProfile>('AVAILABLE');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<AvailabilityProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    fetchProfile(accessToken)
      .then((current) => {
        if (active) {
          setProfile(current);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [accessToken]);

  const select = useCallback(
    async (next: AvailabilityProfile) => {
      const previous = profile;
      setProfile(next);
      setSaving(next);
      setError(null);
      try {
        const saved = await saveProfile(accessToken, next);
        setProfile(saved);
      } catch {
        // The optimistic value stays on screen: the user's intent is not lost, and
        // the message says the cloud copy is not in force yet.
        setError(SAVE_ERROR);
        setProfile(previous);
      } finally {
        setSaving(null);
      }
    },
    [accessToken, profile],
  );

  return (
    <View className="flex-1 bg-[#f8f7fb] px-5" style={{ paddingTop: insets.top + 16 }}>
      <View className="flex-row items-center">
        {onBack ? (
          <Pressable
            testID="user-status-back-button"
            accessibilityRole="button"
            onPress={onBack}
            className="-ml-2 mr-2 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
          >
            <Text className="text-xl text-[#373242]">←</Text>
          </Pressable>
        ) : null}
        <Text className="text-[25px] font-semibold text-[#171525]">Estado del usuario</Text>
      </View>

      <Text className="mt-2 text-sm text-[#777382]">
        Ajusta cómo tratamos las llamadas desconocidas.
      </Text>

      {error ? (
        <Text testID="user-status-error" className="mt-3 text-sm text-[#b42318]">
          {error}
        </Text>
      ) : null}

      {loading ? (
        <View testID="user-status-loading" className="mt-10 items-center">
          <ActivityIndicator color="#6452dd" />
        </View>
      ) : (
        AVAILABILITY_PROFILES.map((candidate) => {
          const selected = candidate === profile;
          return (
            <Pressable
              key={candidate}
              testID={`user-status-${candidate.toLowerCase()}`}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => void select(candidate)}
              className={`mt-3 rounded-2xl border p-4 ${
                selected ? 'border-brand bg-white' : 'border-[#e9e6ee] bg-white/60'
              }`}
            >
              <View className="flex-row items-center justify-between">
                <Text className="text-base font-semibold text-[#11181c]">
                  {PROFILE_LABELS[candidate].label}
                </Text>
                {saving === candidate ? <ActivityIndicator color="#6452dd" /> : null}
              </View>
              <Text className="mt-1 text-xs text-[#777382]">
                {PROFILE_LABELS[candidate].description}
              </Text>
            </Pressable>
          );
        })
      )}
    </View>
  );
}
