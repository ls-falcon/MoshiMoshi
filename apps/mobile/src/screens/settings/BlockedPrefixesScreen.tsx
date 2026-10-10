import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { extractApiErrorMessage } from '../../api/auth';
import {
  createBlockedPrefix,
  deleteBlockedPrefix,
  fetchBlockedPrefixes,
} from '../../api/calls';
import type { BlockedPrefix } from '../../api/calls';
import { persistPrefixesLocally } from '../../services/sync/local-prefix-store';
import type { PersistPrefixes } from '../../services/sync/local-prefix-store';

/**
 * Spec 007 RF-15, RF-16, RF-17, RF-20: the prefix blocklist screen.
 *
 * All copy is Spanish because it is read by the user (RF-20); the stored statuses
 * and API error codes stay English.
 *
 * ## Why the displayed value is the composed number
 *
 * Each row shows `+5114` rather than the country and digits separately, because
 * that is the string both this device and the network leg compare against. Showing
 * the same value the filter uses removes any chance the user reads a rule
 * differently from how it is enforced.
 */

export interface BlockedPrefixesScreenProps {
  accessToken: string;
  onBack?: () => void;
  /**
   * RF-14: mirrors the rule set into local SQLite after a successful mutation.
   *
   * Defaults to the real device write. Injectable purely so the component can be
   * tested without `expo-sqlite`. It receives the list the screen has *already*
   * re-read from the API, so persisting costs no extra network round trip — which
   * matters because this runs on the UI path of a tap.
   */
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
function groupByCountry(prefixes: BlockedPrefix[]): Array<[string, BlockedPrefix[]]> {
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

/**
 * Fetches the authoritative list and mirrors it into local SQLite (RF-14).
 *
 * Deliberately performs no `setState`, so both the mount effect and the
 * post-mutation refresh can share it without the mount effect assigning state
 * synchronously, which mobile lint rejects.
 *
 * `persistPrefixesLocally` swallows its own failures, so a local write problem
 * cannot turn a change the backend already accepted into a visible error. The
 * signature takes the list the screen has *already* re-read, so persisting costs
 * no extra network round trip on the UI path of a tap.
 */
const refresh = useCallback(async (): Promise<BlockedPrefix[]> => {
  const result = await fetchBlockedPrefixes(accessToken);

  try {
    await persistPrefixes(result);
  } catch {
    // Best effort, and deliberately isolated from the fetch above. The backend
    // has already accepted this list, so a local write failure is staleness that
    // the next sync repairs — it must never stop the user from *seeing* rules
    // that are in force, nor turn a successful change into an error.
  }

  return result;
}, [accessToken, persistPrefixes]);

/** Re-reads the list after a successful mutation. */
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
  // The load lives in `.then` rather than being awaited in the effect body, so
  // the effect itself never sets state synchronously.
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
      // The API's own Spanish message (duplicate, redundant, country block) is
      // shown verbatim rather than replaced with generic copy.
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

  // The header is rendered in every state, including loading, so the back action
  // is always reachable and the screen never feels like a dead end.
  const header = (
    <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
      {onBack ? (
        <Pressable
          testID="prefixes-back-button"
          accessibilityRole="button"
          onPress={onBack}
          style={styles.backButton}
        >
          <Text style={styles.backLabel}>Volver</Text>
        </Pressable>
      ) : null}
      <Text style={styles.title}>Prefijos bloqueados</Text>
    </View>
  );

  if (loading) {
    return (
      <View style={styles.screen}>
        {header}
        <View style={styles.centered} testID="prefixes-loading">
          <ActivityIndicator color="#1f6feb" />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      {header}

      <ScrollView contentContainerStyle={styles.content}>
        {error ? (
          <Text testID="prefixes-error" style={styles.error}>
            {error}
          </Text>
        ) : null}

        {prefixes.length === 0 && !error ? (
          <View testID="prefixes-empty" style={styles.empty}>
            <Text style={styles.emptyTitle}>{EMPTY_MESSAGE}</Text>
            <Text style={styles.emptyHint}>{EMPTY_HINT}</Text>
          </View>
        ) : null}

        {groupByCountry(prefixes).map(([country, entries]) => (
          <View key={country} testID={`prefix-group-${country}`} style={styles.group}>
            <Text style={styles.groupTitle}>{country}</Text>
            {entries.map((entry) => (
              <View
                key={entry.prefixId}
                testID={`prefix-row-${entry.prefixId}`}
                style={styles.row}
              >
                <Text style={styles.value}>{entry.blockedNumber}</Text>
                <Pressable
                  testID={`prefix-delete-${entry.prefixId}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${DELETE_LABEL} ${entry.blockedNumber}`}
                  onPress={() => void remove(entry.prefixId)}
                  style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}
                >
                  <Text style={styles.deleteLabel}>{DELETE_LABEL}</Text>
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
        style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}
      >
        <Text style={styles.addLabel}>{ADD_LABEL}</Text>
      </Pressable>

      <Modal visible={modalVisible} transparent animationType="fade" onRequestClose={closeModal}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{ADD_LABEL}</Text>

            <Text style={styles.fieldLabel}>País (ISO 3166-1)</Text>
            <TextInput
              testID="prefix-add-country-input"
              accessibilityLabel="Código de país"
              style={styles.input}
              value={countryCode}
              onChangeText={setCountryCode}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={2}
              placeholder="PE"
              placeholderTextColor="#c4ccd6"
            />

            <Text style={styles.fieldLabel}>Prefijo</Text>
            <TextInput
              testID="prefix-add-digits-input"
              accessibilityLabel="Dígitos del prefijo"
              style={styles.input}
              value={digits}
              onChangeText={setDigits}
              keyboardType="number-pad"
              placeholder="14"
              placeholderTextColor="#c4ccd6"
            />

            {formError ? (
              <Text testID="prefix-add-error" style={styles.error}>
                {formError}
              </Text>
            ) : null}

            <View style={styles.modalActions}>
              <Pressable
                testID="prefix-add-cancel-button"
                accessibilityRole="button"
                onPress={closeModal}
                style={styles.modalSecondaryButton}
              >
                <Text style={styles.modalSecondaryLabel}>{ADD_CANCEL_LABEL}</Text>
              </Pressable>
              <Pressable
                testID="prefix-add-submit-button"
                accessibilityRole="button"
                accessibilityState={{ disabled: saving }}
                disabled={saving}
                onPress={() => void submit()}
                style={styles.modalPrimaryButton}
              >
                <Text style={styles.modalPrimaryLabel}>{ADD_SUBMIT_LABEL}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f5f7fa' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 16 },
  backButton: { paddingVertical: 8, paddingRight: 12 },
  backLabel: { fontSize: 15, color: '#1f6feb', fontWeight: '600' },
  title: { flex: 1, fontSize: 24, fontWeight: '700', color: '#11181c' },
  content: { padding: 16, paddingBottom: 96 },
  group: { marginBottom: 20 },
  groupTitle: { fontSize: 13, fontWeight: '700', color: '#5b6472', marginBottom: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e4e8ee',
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
  },
  value: { fontSize: 17, fontWeight: '600', color: '#11181c', fontFamily: 'monospace' },
  deleteButton: { paddingVertical: 6, paddingHorizontal: 10 },
  deleteLabel: { fontSize: 14, color: '#b42318', fontWeight: '600' },
  pressed: { opacity: 0.7 },
  empty: { alignItems: 'center', paddingVertical: 48 },
  emptyTitle: { fontSize: 16, fontWeight: '600', color: '#11181c' },
  emptyHint: { fontSize: 13, color: '#8a94a6', marginTop: 8, textAlign: 'center' },
  error: { fontSize: 14, color: '#b42318', marginBottom: 12 },
  addButton: {
    position: 'absolute',
    right: 16,
    bottom: 24,
    backgroundColor: '#1f6feb',
    borderRadius: 999,
    paddingVertical: 14,
    paddingHorizontal: 20,
  },
  addLabel: { color: '#ffffff', fontSize: 15, fontWeight: '600' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(17,24,28,0.45)', justifyContent: 'center', padding: 24 },
  modalCard: { backgroundColor: '#ffffff', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 18, fontWeight: '700', color: '#11181c', marginBottom: 16 },
  fieldLabel: { fontSize: 13, color: '#5b6472', marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#d0d7de',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: '#11181c',
    marginBottom: 14,
  },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 4 },
  modalSecondaryButton: { paddingVertical: 12, paddingHorizontal: 16 },
  modalSecondaryLabel: { fontSize: 15, color: '#5b6472', fontWeight: '600' },
  modalPrimaryButton: { paddingVertical: 12, paddingHorizontal: 20, borderRadius: 10, backgroundColor: '#1f6feb' },
  modalPrimaryLabel: { color: '#ffffff', fontSize: 15, fontWeight: '600' },
});