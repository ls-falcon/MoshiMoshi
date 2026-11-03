import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check } from 'lucide-react-native';

import { AVAILABILITY_PROFILES, PROFILE_LABELS } from '@moshimoshi/shared';
import type { AvailabilityProfile } from '@moshimoshi/shared';

import { saveProfile } from '../../api/profile';
import { Text } from '../../components/AppText';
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
      } catch {
        setError(SAVE_ERROR);
      } finally {
        setSaving(null);
      }
    },
    [accessToken, db],
  );

  return (
    <View className="flex-1 bg-canvas px-5" style={{ paddingTop: insets.top + 16 }}>
      <View className="flex-row items-center">
        {onBack ? (
          <Pressable
            testID="user-status-back-button"
            accessibilityRole="button"
            accessibilityLabel="Volver"
            onPress={onBack}
            className="-ml-2 mr-2 h-10 w-10 items-center justify-center rounded-icon active:bg-brand-soft"
          >
            <ArrowLeft size={22} color="#4a4654" strokeWidth={1.75} />
          </Pressable>
        ) : null}
        <Text className="text-[25px] font-semibold text-ink">Estado del usuario</Text>
      </View>

      <Text className="mt-2 text-sm text-secondary">
        Ajusta cómo tratamos las llamadas desconocidas.
      </Text>

      {error ? (
        <Text testID="user-status-error" className="mt-3 text-sm text-danger">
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
              className={`mt-3 rounded-card border p-4 ${
                selected ? 'border-brand bg-card' : 'border-line bg-card'
              }`}
            >
              <View className="flex-row items-center justify-between">
                <Text className="text-base font-semibold text-ink">
                  {PROFILE_LABELS[candidate].label}
                </Text>
                {saving === candidate ? (
                  <ActivityIndicator color="#6452dd" />
                ) : selected ? (
                  <Check size={18} color="#6452dd" strokeWidth={2.2} />
                ) : null}
              </View>
              <Text className="mt-1 text-xs text-muted">
                {PROFILE_LABELS[candidate].description}
              </Text>
            </Pressable>
          );
        })
      )}
    </View>
  );
}
