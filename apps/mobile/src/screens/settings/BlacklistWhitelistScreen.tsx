import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ListRenderItem } from 'react-native';
import { ArrowLeft, Check, ListChecks, Plus } from 'lucide-react-native';

import {
  parseListNumber,
  PERSONAL_LIST_ERROR_MESSAGES,
} from '@moshimoshi/shared';
import type { PersonalListKind } from '@moshimoshi/shared';

import { Text } from '../../components/AppText';
import { TextInput } from '../../components/AppTextInput';
import { localSyncedPersonalListStore } from '../../services/lists/personal-list-sync';
import {
  getCachedContactName,
  loadContactIndex,
} from '../../services/lists/contact-index';
import type {
  ContactNameUpdate,
  ListMutationResult,
  LocalPersonalListEntry,
  PersonalListStore,
} from '../../services/lists/personal-list-store';
import { formatAddedDate } from './formatListDate';

/**
 * Spec 015 RF-1 through RF-7, RF-19 through RF-21, RF-23: the personal lists.
 *
 * The screen talks to the local store only. There is no network call here, so
 * every operation works offline (RF-13, RF-25); synchronization is a separate
 * concern that observes the same store.
 */

export interface BlacklistWhitelistScreenProps {
  onBack?: () => void;
  store?: PersonalListStore;
}

const LOAD_FALLBACK = 'No pudimos cargar tus listas.';
const SAVE_FALLBACK = 'No pudimos guardar el número.';
const DELETE_FALLBACK = 'No pudimos eliminar el número.';
const DUPLICATE_MESSAGE = 'Ese número ya está en esta lista.';
const NOT_FOUND_MESSAGE = 'Ese número ya no está en la lista.';
const ADD_LABEL = 'Añadir número';
const SAVE_LABEL = 'Guardar';
const CANCEL_LABEL = 'Cancelar';
const EDIT_LABEL = 'Editar';
const DELETE_LABEL = 'Eliminar';
const IMPORT_LABEL = 'Importar contactos';
const IMPORT_TITLES: Readonly<Record<PersonalListKind, string>> = Object.freeze({
  ALLOW: 'Importar a la lista blanca',
  BLOCK: 'Importar a la lista negra',
});
const IMPORT_HINT = 'Selecciona los contactos que quieras añadir. Solo se ofrecen los que no están en ninguna lista.';
const IMPORT_EMPTY = 'No hay contactos disponibles para importar.';
const IMPORT_NO_MATCH = 'No hay contactos que coincidan.';
const IMPORT_ADD_LABEL = 'Añadir seleccionados';
const IMPORT_PERMISSION_DENIED = 'No se pudo acceder a los contactos.';
const IMPORT_READ_FAILED = 'No pudimos leer tus contactos. Inténtalo de nuevo.';

const TAB_LABELS: Readonly<Record<PersonalListKind, string>> = Object.freeze({
  ALLOW: 'Lista blanca',
  BLOCK: 'Lista negra',
});

const LIST_NAMES: Readonly<Record<PersonalListKind, string>> = Object.freeze({
  ALLOW: 'la lista blanca',
  BLOCK: 'la lista negra',
});

const EMPTY_MESSAGES: Readonly<Record<PersonalListKind, string>> = Object.freeze({
  ALLOW: 'No tienes números permitidos',
  BLOCK: 'No tienes números bloqueados',
});

const EMPTY_HINTS: Readonly<Record<PersonalListKind, string>> = Object.freeze({
  ALLOW: 'Los números de esta lista llamarán directamente, sin pasar por el asistente.',
  BLOCK: 'Las llamadas de estos números se rechazarán antes de que suenen.',
});

type ContactImportItem = {
  id: string;
  name: string;
  e164: string;
};

type EditorState = { mode: 'add' } | { mode: 'edit'; currentNumber: string };

type EntriesByKind = Record<PersonalListKind, LocalPersonalListEntry[]>;

const EMPTY_ENTRIES: EntriesByKind = { ALLOW: [], BLOCK: [] };

/** Case- and accent-insensitive, so `jose` matches `José`. */
function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

function movedNotice(removedFrom: PersonalListKind): string {
  return `Se movió desde ${LIST_NAMES[removedFrom]}.`;
}

interface RowProps {
  entry: LocalPersonalListEntry;
  onEdit: (phoneNumber: string) => void;
  onDelete: (phoneNumber: string) => void;
}

const PersonalListRow = memo(function PersonalListRow({
  entry,
  onEdit,
  onDelete,
}: RowProps) {
  return (
    <View
      testID={`list-row-${entry.phoneNumber}`}
      className="mb-2 rounded-card border border-line bg-card px-4 py-3"
    >
      <View className="flex-row items-center justify-between">
        <Text className="flex-1 text-[17px] font-semibold text-ink" numberOfLines={1}>
          {entry.displayName || entry.phoneNumber}
        </Text>
        <View className="flex-row">
          <Pressable
            testID={`list-edit-${entry.phoneNumber}`}
            accessibilityRole="button"
            accessibilityLabel={`${EDIT_LABEL} ${entry.phoneNumber}`}
            onPress={() => onEdit(entry.phoneNumber)}
            className="rounded-small px-2.5 py-1.5 active:bg-brand-soft"
          >
            <Text className="text-sm font-semibold text-brand">{EDIT_LABEL}</Text>
          </Pressable>
          <Pressable
            testID={`list-delete-${entry.phoneNumber}`}
            accessibilityRole="button"
            accessibilityLabel={`${DELETE_LABEL} ${entry.phoneNumber}`}
            onPress={() => onDelete(entry.phoneNumber)}
            className="ml-1 rounded-small px-2.5 py-1.5 active:bg-danger-soft"
          >
            <Text className="text-sm font-semibold text-danger">{DELETE_LABEL}</Text>
          </Pressable>
        </View>
      </View>
      <Text className="mt-1 text-[13px] text-muted">
        {entry.displayName
          ? `${entry.phoneNumber} · Agregado el ${formatAddedDate(entry.addedAt)}`
          : `Agregado el ${formatAddedDate(entry.addedAt)}`}
      </Text>
    </View>
  );
});

export function BlacklistWhitelistScreen({
  onBack,
  store = localSyncedPersonalListStore,
}: BlacklistWhitelistScreenProps) {
  const insets = useSafeAreaInsets();
  const [kind, setKind] = useState<PersonalListKind>('ALLOW');
  const [entries, setEntries] = useState<EntriesByKind>(EMPTY_ENTRIES);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [numberInput, setNumberInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [importVisible, setImportVisible] = useState(false);
  const [importItems, setImportItems] = useState<ContactImportItem[]>([]);
  const [importQuery, setImportQuery] = useState('');
  const [selectedImports, setSelectedImports] = useState<Record<string, boolean>>({});
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSaving, setImportSaving] = useState(false);

  const reload = useCallback(async () => {
    const [allow, block] = await Promise.all([
      store.list('ALLOW'),
      store.list('BLOCK'),
    ]);
    setEntries({ ALLOW: allow, BLOCK: block });
  }, [store]);

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const [allow, block] = await Promise.all([
          store.list('ALLOW'),
          store.list('BLOCK'),
        ]);
        if (!active) {
          return;
        }
        setEntries({ ALLOW: allow, BLOCK: block });
        setLoadError(null);
      } catch {
        if (active) {
          setLoadError(LOAD_FALLBACK);
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [store]);

  const changeKind = (next: PersonalListKind) => {
    setKind(next);
    setNotice(null);
  };

  /**
   * Spec 015: names are refreshed after the screen is painted, never before it.
   *
   * The list shows the stored `display_name` immediately; this pass reads the
   * agenda (once, cached for two minutes) and overwrites any name that changed,
   * because the agenda is the source of truth.
   */
  useEffect(() => {
    if (loading) {
      return;
    }
    // Nothing listed means nothing to name; wait until a list has entries so the
    // first read happens only when it can change something.
    if (entries.ALLOW.length === 0 && entries.BLOCK.length === 0) {
      return;
    }

    let active = true;
    void (async () => {
      try {
        // `loadContactIndex` returns the cached agenda when it is still fresh, so
        // this also names a number added after the last import without another
        // read. It runs again whenever the entries change, and stops once the
        // stored names match the agenda.
        const index = await loadContactIndex();
        if (!active || index === null) {
          return;
        }
        const updates: ContactNameUpdate[] = [];
        for (const listKind of ['ALLOW', 'BLOCK'] as const) {
          for (const entry of entries[listKind]) {
            const name = index.names.get(entry.phoneNumber);
            if (name !== undefined && name !== entry.displayName) {
              updates.push({
                kind: listKind,
                phoneNumber: entry.phoneNumber,
                displayName: name,
              });
            }
          }
        }
        if (updates.length === 0) {
          return;
        }
        await store.applyDisplayNames(updates);
        if (active) {
          await reload();
        }
      } catch {
        // A failed refresh leaves the stored names in place; it is cosmetic.
      }
    })();

    return () => {
      active = false;
    };
  }, [entries, loading, reload, store]);

  const openAdd = () => {
    setEditor({ mode: 'add' });
    setNumberInput('');
    setFormError(null);
    setNotice(null);
  };

  const openImport = useCallback(async () => {
    setImportVisible(true);
    setImportLoading(true);
    setImportError(null);
    setImportItems([]);
    setImportQuery('');
    setSelectedImports({});
    setNotice(null);

    try {
      // Spec 015: one cached agenda read powers both the import list and the
      // names shown next to stored numbers. Null means no permission and no cache.
      const index = await loadContactIndex();
      if (index === null) {
        setImportError(IMPORT_PERMISSION_DENIED);
        return;
      }

      const existing = new Set(
        [...entries.ALLOW, ...entries.BLOCK].map((entry) => entry.phoneNumber),
      );

      setImportItems(
        index.items
          .filter((item) => !existing.has(item.e164))
          .map((item) => ({
            id: item.id,
            name: item.name.length > 0 ? item.name : item.e164,
            e164: item.e164,
          })),
      );
    } catch {
      setImportError(IMPORT_READ_FAILED);
    } finally {
      setImportLoading(false);
    }
  }, [entries.ALLOW, entries.BLOCK]);

  const filteredImportItems = useMemo(() => {
    const query = normalizeSearchText(importQuery);
    if (query.length === 0) {
      return importItems;
    }
    const digits = digitsOnly(importQuery);
    return importItems.filter(
      (item) =>
        normalizeSearchText(item.name).includes(query) ||
        (digits.length > 0 && digitsOnly(item.e164).includes(digits)),
    );
  }, [importItems, importQuery]);

  const toggleImport = useCallback((id: string) => {
    setSelectedImports((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const confirmImport = useCallback(async () => {
    const toAdd = importItems.filter((item) => selectedImports[item.id]);
    if (toAdd.length === 0) {
      setImportVisible(false);
      return;
    }

    setImportSaving(true);
    setImportError(null);
    try {
      for (const item of toAdd) {
        const result = await store.add(kind, item.e164);
        if (!result.ok && result.reason === 'LIST_FULL') {
          break;
        }
      }
      await reload();
      setNotice(null);
      setImportVisible(false);
      setSelectedImports({});
    } catch {
      setImportError(SAVE_FALLBACK);
    } finally {
      setImportSaving(false);
    }
  }, [importItems, kind, reload, selectedImports, store]);

  const closeImport = useCallback(() => {
    setImportVisible(false);
    setImportError(null);
  }, []);

  const openEdit = useCallback((phoneNumber: string) => {
    setEditor({ mode: 'edit', currentNumber: phoneNumber });
    setNumberInput(phoneNumber);
    setFormError(null);
    setNotice(null);
  }, []);

  const closeEditor = () => {
    setEditor(null);
    setFormError(null);
  };

  const deleteEntry = useCallback(
    (phoneNumber: string) => {
      void (async () => {
        try {
          await store.remove(kind, phoneNumber);
          await reload();
          setNotice(null);
          setLoadError(null);
        } catch {
          setLoadError(DELETE_FALLBACK);
        }
      })();
    },
    [kind, reload, store],
  );

  const submit = async () => {
    if (!editor) {
      return;
    }

    const parsed = parseListNumber(numberInput);
    if (!parsed.ok) {
      setFormError(PERSONAL_LIST_ERROR_MESSAGES.INVALID_NUMBER);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const result: ListMutationResult =
        editor.mode === 'add'
          ? await store.add(kind, parsed.e164)
          : await store.update(kind, editor.currentNumber, parsed.e164);

      if (!result.ok) {
        if (result.reason === 'DUPLICATE') {
          setFormError(DUPLICATE_MESSAGE);
        } else if (result.reason === 'LIST_FULL') {
          setFormError(PERSONAL_LIST_ERROR_MESSAGES.LIST_FULL);
        } else {
          setFormError(NOT_FOUND_MESSAGE);
          closeEditor();
          await reload();
        }
        return;
      }

      // Spec 015: the display name comes from the agenda cache. Editing a number
      // cleared the old name in the store, so this applies the one for the new
      // number when the agenda knows it.
      const displayName = getCachedContactName(parsed.e164) ?? '';
      await store
        .applyDisplayNames([{ kind, phoneNumber: parsed.e164, displayName }])
        .catch(() => undefined);

      setEditor(null);
      setNotice(result.removedFrom ? movedNotice(result.removedFrom) : null);
      setLoadError(null);
      await reload();
    } catch {
      setFormError(SAVE_FALLBACK);
    } finally {
      setSaving(false);
    }
  };

  const renderItem: ListRenderItem<LocalPersonalListEntry> = useCallback(
    ({ item }) => (
      <PersonalListRow entry={item} onEdit={openEdit} onDelete={deleteEntry} />
    ),
    [deleteEntry, openEdit],
  );

  const header = (
    <View className="px-5 pb-2" style={{ paddingTop: insets.top + 16 }}>
      {onBack ? (
        <Pressable
          testID="blacklist-whitelist-back-button"
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={onBack}
          className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-icon active:bg-brand-soft"
        >
          <ArrowLeft size={22} color="#4a4654" strokeWidth={1.75} />
        </Pressable>
      ) : null}
      <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
        CONFIGURACIÓN
      </Text>
      <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-ink">
        Lista negra / lista blanca
      </Text>
      <Text className="mt-1 text-sm text-secondary">
        Controla quién puede contactarte
      </Text>
    </View>
  );

  const tabs = (
    <View className="mx-5 mb-3 flex-row rounded-card bg-brand-soft p-1">
      {(['ALLOW', 'BLOCK'] as const).map((tabKind) => {
        const selected = tabKind === kind;
        return (
          <Pressable
            key={tabKind}
            testID={`lists-tab-${tabKind}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => changeKind(tabKind)}
            className={`flex-1 items-center rounded-small py-2.5 ${
              selected ? 'bg-card' : ''
            }`}
          >
            <Text
              className={`text-sm font-semibold ${
                selected ? 'text-ink' : 'text-muted'
              }`}
            >
              {`${TAB_LABELS[tabKind]} (${entries[tabKind].length})`}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  if (loading) {
    return (
      <View className="flex-1 bg-canvas">
        {header}
        <View className="flex-1 items-center justify-center" testID="lists-loading">
          <ActivityIndicator color="#6452dd" />
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-canvas">
      {header}
      {tabs}

      {loadError ? (
        <View className="mx-5 mb-2">
          <Text testID="lists-error" className="text-sm text-danger">
            {loadError}
          </Text>
          <Pressable
            testID="lists-retry-button"
            accessibilityRole="button"
            onPress={() => {
              setLoading(true);
              void reload().finally(() => setLoading(false));
            }}
            className="mt-2 self-start rounded-small bg-brand px-4 py-2 active:opacity-80"
          >
            <Text className="text-sm font-semibold text-white">Reintentar</Text>
          </Pressable>
        </View>
      ) : null}

      {notice ? (
        <Text
          testID="lists-notice"
          className="mx-5 mb-2 rounded-small bg-brand-soft px-3 py-2 text-sm text-brand-deep"
        >
          {notice}
        </Text>
      ) : null}

      <FlatList
        testID="lists-flat-list"
        data={entries[kind]}
        keyExtractor={(entry) => entry.phoneNumber}
        renderItem={renderItem}
        className="px-5"
        contentContainerStyle={
          entries[kind].length === 0
            ? { flexGrow: 1, justifyContent: 'center' }
            : { paddingBottom: 96 }
        }
        ListEmptyComponent={
          <View testID="lists-empty" className="items-center px-6">
            <View className="h-16 w-16 items-center justify-center rounded-empty bg-brand-soft">
              <ListChecks size={26} color="#6452dd" strokeWidth={1.75} />
            </View>
            <Text className="mt-5 text-center text-lg font-semibold text-ink">
              {EMPTY_MESSAGES[kind]}
            </Text>
            <Text className="mt-2 max-w-[260px] text-center text-sm leading-6 text-muted">
              {EMPTY_HINTS[kind]}
            </Text>
          </View>
        }
      />

      {/*
        Spec 015 RF-8 (2026-11-06): the import fills the list currently shown, so
        the button follows the tab and the dialog names the destination.
      */}
      <Pressable
        testID="lists-import-button"
        accessibilityRole="button"
        onPress={() => void openImport()}
        style={{ bottom: insets.bottom + 78 }}
        className="absolute left-5 right-5 h-[54px] flex-row items-center justify-center gap-2 rounded-button border border-line-strong bg-card active:scale-[0.985]"
      >
        <Text className="text-[15px] font-semibold text-brand-deep">{IMPORT_LABEL}</Text>
      </Pressable>

      <Pressable
        testID="lists-add-button"
        accessibilityRole="button"
        onPress={openAdd}
        style={{ bottom: insets.bottom + 16 }}
        className="absolute left-5 right-5 h-[54px] flex-row items-center justify-center gap-2 rounded-button bg-brand active:scale-[0.985]"
      >
        <Plus size={18} color="#ffffff" strokeWidth={2.2} />
        <Text className="text-[15px] font-semibold text-white">{ADD_LABEL}</Text>
      </Pressable>

      <Modal
        visible={importVisible}
        transparent
        animationType="fade"
        onRequestClose={closeImport}
        accessibilityViewIsModal
      >
        <View className="flex-1 justify-center bg-ink/50 p-6">
          <View className="rounded-panel bg-card p-5" style={{ maxHeight: '80%' }}>
            <Text className="mb-1 text-lg font-bold text-ink">
              {IMPORT_TITLES[kind]}
            </Text>
            <Text className="mb-4 text-[13px] text-muted">
              {IMPORT_HINT}
            </Text>

            {importLoading ? (
              <View className="items-center py-6">
                <ActivityIndicator color="#6452dd" />
              </View>
            ) : null}

            {importError ? (
              <Text className="mb-3 text-sm text-danger">
                {importError}
              </Text>
            ) : null}

            {!importLoading && !importError ? (
              <>
                <TextInput
                  testID="lists-import-search"
                  accessibilityLabel="Buscar contacto"
                  value={importQuery}
                  onChangeText={setImportQuery}
                  placeholder="Buscar por nombre o número"
                  placeholderTextColor="#6f6a7a"
                  autoCorrect={false}
                  className="mb-3 rounded-input border border-line-strong px-3 py-2.5 text-sm text-ink"
                />
                <FlatList
                  data={filteredImportItems}
                  keyExtractor={(item) => item.id}
                  className="max-h-[280px]"
                  initialNumToRender={20}
                  windowSize={7}
                  keyboardShouldPersistTaps="handled"
                  ListEmptyComponent={
                    <Text className="py-4 text-center text-sm text-muted">
                      {importQuery.trim().length > 0 ? IMPORT_NO_MATCH : IMPORT_EMPTY}
                    </Text>
                  }
                renderItem={({ item }) => {
                  const selected = !!selectedImports[item.id];
                  return (
                    <Pressable
                      onPress={() => toggleImport(item.id)}
                      className={`mb-2 flex-row items-center rounded-small border px-3 py-2.5 ${
                        selected
                          ? 'border-brand bg-brand-soft'
                          : 'border-line-strong bg-card'
                      }`}
                    >
                      <View
                        className={`mr-3 h-5 w-5 items-center justify-center rounded-full border ${
                          selected ? 'border-brand bg-brand' : 'border-line-strong'
                        }`}
                      >
                        {selected ? <Check size={13} color="#ffffff" strokeWidth={2.6} /> : null}
                      </View>
                      <View className="flex-1">
                        <Text className="text-sm font-semibold text-ink">
                          {item.name}
                        </Text>
                        <Text className="text-xs text-muted">
                          {item.e164}
                        </Text>
                      </View>
                    </Pressable>
                  );
                }}
                />
              </>
            ) : null}

            <View className="mt-4 flex-row justify-end">
              <Pressable
                accessibilityRole="button"
                onPress={closeImport}
                className="justify-center rounded-small px-4 py-3"
              >
                <Text className="text-[15px] font-semibold text-secondary">
                  {CANCEL_LABEL}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={importSaving}
                onPress={() => void confirmImport()}
                className="ml-2 min-w-[140px] items-center justify-center rounded-small bg-brand px-5 py-3 active:scale-[0.985]"
              >
                <Text className="text-[15px] font-semibold text-white">
                  {IMPORT_ADD_LABEL}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={editor !== null}
        transparent
        animationType="fade"
        onRequestClose={closeEditor}
        accessibilityViewIsModal
      >
        <View className="flex-1 justify-center bg-ink/50 p-6">
          <View className="rounded-panel bg-card p-5">
            <Text className="mb-1 text-lg font-bold text-ink">
              {editor?.mode === 'edit'
                ? 'Editar número'
                : `Añadir a ${LIST_NAMES[kind]}`}
            </Text>
            <Text className="mb-4 text-[13px] text-muted">
              Ingresa el número en formato internacional, por ejemplo +51999999999.
            </Text>

            <TextInput
              testID="list-number-input"
              accessibilityLabel="Número de teléfono"
              className="mb-3.5 rounded-input border border-line-strong px-3 py-3 text-base text-ink"
              value={numberInput}
              onChangeText={setNumberInput}
              keyboardType="phone-pad"
              autoFocus
              autoCorrect={false}
              placeholder="+51999999999"
              placeholderTextColor="#6f6a7a"
            />

            {formError ? (
              <Text testID="list-form-error" className="mb-3 text-sm text-danger">
                {formError}
              </Text>
            ) : null}

            <View className="flex-row justify-end">
              <Pressable
                testID="list-cancel-button"
                accessibilityRole="button"
                onPress={closeEditor}
                className="justify-center rounded-small px-4 py-3"
              >
                <Text className="text-[15px] font-semibold text-secondary">
                  {CANCEL_LABEL}
                </Text>
              </Pressable>
              <Pressable
                testID="list-save-button"
                accessibilityRole="button"
                accessibilityState={{ disabled: saving }}
                disabled={saving}
                onPress={() => void submit()}
                className="ml-2 min-w-[96px] items-center justify-center rounded-small bg-brand px-5 py-3 active:scale-[0.985]"
              >
                <Text className="text-[15px] font-semibold text-white">{SAVE_LABEL}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
