import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AVAILABILITY_PROFILES, PROFILE_LABELS } from '@moshimoshi/shared';
import type { AvailabilityProfile } from '@moshimoshi/shared';

import { saveProfile } from '../../api/profile';
import type { SqliteExecutor } from '../../services/database/database';
import { readLocalProfile, saveProfileEverywhere } from '../../services/profile/local-profile';

export interface UserStatusScreenProps {
  accessToken: string;
  db: SqliteExecutor;
  onBack?: () => void;
}

const SAVE_ERROR = 'No pudimos avisar al servidor. El perfil queda guardado en este teléfono.';

/**
 * Spec 022: the availability profile selector.
 *
 * The three options come from the shared contract, so their labels cannot drift
 * from what the API and the assistant use. Selecting one writes the local row first
 * (RF-13): the choice survives a restart even if the mirror fails, and the message
 * says when the cloud copy is not in force yet.
 */
export function UserStatusScreen({ accessToken, db, onBack }: UserStatusScreenProps) {
  const insets = useSafeAreaInsets();
  const [profile, setProfile] = useState<AvailabilityProfile>('AVAILABLE');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<AvailabilityProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    readLocalProfile(db)
      .then((local) => {
        if (active) {
          setProfile(local.profile);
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
  }, [db]);

  const select = useCallback(
    async (next: AvailabilityProfile) => {
      setProfile(next);
      setSaving(next);
      setError(null);
      try {
        const cloudActive = await saveProfileEverywhere(
          db,
          { save: saveProfile },
          accessToken,
          next,
        );
        if (!cloudActive) {
          setError(SAVE_ERROR);
        }
      } finally {
        setSaving(null);
      }
    },
    [accessToken, db],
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
