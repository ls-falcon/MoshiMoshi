import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Ban, Plus } from 'lucide-react-native';

import { extractApiErrorMessage } from '../../api/auth';
import {
  createBlockedPrefix,
  deleteBlockedPrefix,
  fetchBlockedPrefixes,
} from '../../api/calls';
import type { BlockedPrefix } from '../../api/calls';
import { Text } from '../../components/AppText';
import { TextInput } from '../../components/AppTextInput';
import { CountryField, countryChoice } from '../../components/CountryField';
import { persistPrefixesLocally } from '../../services/sync/local-prefix-store';
import type { PersistPrefixes } from '../../services/sync/local-prefix-store';

/**
 * Spec 007 RF-15, RF-16, RF-17, RF-20: the prefix blocklist screen. Restyled to
 * match `figmaPrototipes` (Tailwind via NativeWind v4).
 *
 * All copy is Spanish because it is read by the user (RF-20); the stored statuses
 * and API error codes stay English.
 *
 * Each row shows the composed number (`+5114`) rather than country and digits
 * separately, because that is the string both this device and the network leg
 * compare against.
 */

export interface BlockedPrefixesScreenProps {
  accessToken: string;
  onBack?: () => void;
  persistPrefixes?: PersistPrefixes;
}

const LOAD_FALLBACK = 'No pudimos cargar tus prefijos bloqueados.';
const EMPTY_MESSAGE = 'No tienes prefijos bloqueados';
const EMPTY_HINT = 'Agrega un prefijo para bloquear rangos completos de un país.';
const INCOMPLETE_MESSAGE = 'Completa el país y el prefijo para continuar.';
const ADD_LABEL = 'Añadir prefijo';
const ADD_SUBMIT_LABEL = 'Guardar';
const ADD_CANCEL_LABEL = 'Cancelar';
const DELETE_LABEL = 'Eliminar';

/** Groups rules by country, preserving the order the API returned them in. */
function groupByCountry(prefixes: BlockedPrefix[]): [string, BlockedPrefix[]][] {
  const groups = new Map<string, BlockedPrefix[]>();
  for (const entry of prefixes) {
    const bucket = groups.get(entry.countryCode);
    if (bucket) {
      bucket.push(entry);
    } else {
      groups.set(entry.countryCode, [entry]);
    }
  }
  return [...groups.entries()];
}

export function BlockedPrefixesScreen({
  accessToken,
  onBack,
  persistPrefixes = persistPrefixesLocally,
}: BlockedPrefixesScreenProps) {
  const insets = useSafeAreaInsets();
  const [prefixes, setPrefixes] = useState<BlockedPrefix[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [countryCode, setCountryCode] = useState('');
  const [digits, setDigits] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async (): Promise<BlockedPrefix[]> => {
    const result = await fetchBlockedPrefixes(accessToken);

    try {
      await persistPrefixes(result);
    } catch {
      // Best effort, isolated from the fetch above.
    }

    return result;
  }, [accessToken, persistPrefixes]);

  const load = useCallback(async () => {
    try {
      setPrefixes(await refresh());
      setError(null);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, LOAD_FALLBACK));
    } finally {
      setLoading(false);
    }
  }, [refresh]);

  useEffect(() => {
    void refresh().then(
      (result) => {
        setPrefixes(result);
        setError(null);
        setLoading(false);
      },
      (failure: unknown) => {
        setError(extractApiErrorMessage(failure, LOAD_FALLBACK));
        setLoading(false);
      },
    );
  }, [refresh]);

  const openModal = () => {
    setCountryCode('');
    setDigits('');
    setFormError(null);
    setModalVisible(true);
  };

  const closeModal = () => {
    setModalVisible(false);
  };

  const submit = async () => {
    const trimmedCountry = countryCode.trim().toUpperCase();
    const trimmedDigits = digits.trim();

    if (trimmedCountry.length === 0 || trimmedDigits.length === 0) {
      setFormError(INCOMPLETE_MESSAGE);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      await createBlockedPrefix(accessToken, trimmedCountry, trimmedDigits);
      setModalVisible(false);
      await load();
    } catch (failure) {
      setFormError(extractApiErrorMessage(failure, 'No pudimos registrar el prefijo.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (prefixId: number) => {
    try {
      await deleteBlockedPrefix(accessToken, prefixId);
      await load();
    } catch (failure) {
      setError(extractApiErrorMessage(failure, 'No pudimos eliminar el prefijo.'));
    }
  };

  const header = (
    <View className="px-5 pb-2" style={{ paddingTop: insets.top + 16 }}>
      {onBack ? (
        <Pressable
          testID="prefixes-back-button"
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={onBack}
          className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-icon active:bg-brand-soft"
        >
          <ArrowLeft size={22} color="#4a4654" strokeWidth={1.75} />
        </Pressable>
      ) : null}
      <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">MOSHIMOSHI</Text>
      <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-ink">
        Prefijos bloqueados
      </Text>
      <Text className="mt-1 text-sm text-secondary">
        Bloquea rangos completos de un país
      </Text>
    </View>
  );

  if (loading) {
    return (
      <View className="flex-1 bg-canvas">
        {header}
        <View className="flex-1 items-center justify-center" testID="prefixes-loading">
          <ActivityIndicator color="#6452dd" />
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-canvas">
      {header}

      <ScrollView className="px-5" contentContainerStyle={{ paddingBottom: 96 }}>
        {error ? (
          <View className="mb-3">
            <Text testID="prefixes-error" className="text-sm text-danger">
              {error}
            </Text>
            <Pressable
              testID="prefixes-retry-button"
              accessibilityRole="button"
              onPress={() => {
                setLoading(true);
                void load();
              }}
              className="mt-2 self-start rounded-small bg-brand px-4 py-2 active:opacity-80"
            >
              <Text className="text-sm font-semibold text-white">Reintentar</Text>
            </Pressable>
          </View>
        ) : null}

        {prefixes.length === 0 && !error ? (
          <View testID="prefixes-empty" className="items-center py-12">
            <View className="h-16 w-16 items-center justify-center rounded-empty bg-brand-soft">
              <Ban size={26} color="#6452dd" strokeWidth={1.75} />
            </View>
            <Text className="mt-4 text-base font-semibold text-ink">{EMPTY_MESSAGE}</Text>
            <Text className="mt-2 text-center text-[13px] text-muted">{EMPTY_HINT}</Text>
          </View>
        ) : null}

        {groupByCountry(prefixes).map(([country, entries]) => (
          <View key={country} testID={`prefix-group-${country}`} className="mb-5">
            <Text className="mb-2 text-[13px] font-bold text-secondary">{country}</Text>
            {entries.map((entry) => (
              <View
                key={entry.prefixId}
                testID={`prefix-row-${entry.prefixId}`}
                className="mb-2 flex-row items-center justify-between rounded-card border border-line bg-card px-4 py-3"
              >
                <Text className="text-[17px] font-semibold text-ink">
                  {entry.blockedNumber}
                </Text>
                <Pressable
                  testID={`prefix-delete-${entry.prefixId}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${DELETE_LABEL} ${entry.blockedNumber}`}
                  onPress={() => void remove(entry.prefixId)}
                  className="rounded-small px-2.5 py-1.5 active:bg-danger-soft"
                >
                  <Text className="text-sm font-semibold text-danger">{DELETE_LABEL}</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ))}
      </ScrollView>

      <Pressable
        testID="prefixes-add-button"
        accessibilityRole="button"
        onPress={openModal}
        style={{ bottom: insets.bottom + 16 }}
        className="absolute left-5 right-5 h-[54px] flex-row items-center justify-center gap-2 rounded-button bg-brand active:scale-[0.985]"
      >
        <Plus size={18} color="#ffffff" strokeWidth={2.2} />
        <Text className="text-[15px] font-semibold text-white">{ADD_LABEL}</Text>
      </Pressable>

      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={closeModal}
        accessibilityViewIsModal
      >
        <View className="flex-1 justify-center bg-ink/50 p-6">
          <View className="rounded-panel bg-card p-5">
            <Text className="mb-4 text-lg font-bold text-ink">{ADD_LABEL}</Text>

            <Text className="mb-1.5 text-[13px] text-secondary">País</Text>
            <CountryField
              testID="prefix-add-country"
              value={countryCode}
              onChange={setCountryCode}
            />

            <Text className="mb-1.5 mt-3.5 text-[13px] text-secondary">Prefijo</Text>
            <TextInput
              testID="prefix-add-digits-input"
              accessibilityLabel="Dígitos del prefijo"
              className="rounded-input border border-line-strong px-3 py-3 text-base text-ink"
              value={digits}
              onChangeText={setDigits}
              keyboardType="number-pad"
              placeholder="14"
              placeholderTextColor="#6f6a7a"
            />
            <Text className="mb-3.5 mt-1.5 text-xs text-muted">
              {countryChoice(countryCode)
                ? `Se bloquea después del código de país +${countryChoice(countryCode)?.callingCode}.`
                : 'Selecciona el país para ver el código de llamada.'}
            </Text>

            {formError ? (
              <Text testID="prefix-add-error" className="mb-3 text-sm text-danger">
                {formError}
              </Text>
            ) : null}

            <View className="flex-row justify-end">
              <Pressable
                testID="prefix-add-cancel-button"
                accessibilityRole="button"
                onPress={closeModal}
                className="justify-center rounded-small px-4 py-3"
              >
                <Text className="text-[15px] font-semibold text-secondary">
                  {ADD_CANCEL_LABEL}
                </Text>
              </Pressable>
              <Pressable
                testID="prefix-add-submit-button"
                accessibilityRole="button"
                accessibilityState={{ disabled: saving }}
                disabled={saving}
                onPress={() => void submit()}
                className="ml-2 min-w-[96px] items-center justify-center rounded-small bg-brand px-5 py-3 active:scale-[0.985]"
              >
                <Text className="text-[15px] font-semibold text-white">{ADD_SUBMIT_LABEL}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
