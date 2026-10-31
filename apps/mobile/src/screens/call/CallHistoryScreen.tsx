import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ListRenderItem } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CALL_HISTORY_CATEGORIES } from '@moshimoshi/shared';
import type { CallHistoryCategory, CallHistoryItem } from '@moshimoshi/shared';

import { extractApiErrorMessage } from '../../api/auth';
import { fetchCallHistory } from '../../api/calls';
import { callDurationLabel, formatRelativeCallTime } from './formatCallTime';

/**
 * Spec 004 RF-12 to RF-24: the user-facing call log. Restyled to match
 * `figmaPrototipes` (Tailwind via NativeWind v4).
 *
 * Reads `GET /calls` and renders one row per call with the E.164 origin, a
 * relative time, the duration as `mm:ss`, and a colour-coded Spanish status
 * badge. The badge colour is keyed on the internal English status, never on the
 * Spanish copy.
 *
 * Since Spec 004 RF-18–24 the list carries five filter chips and a text search.
 * Both narrow server-side, so the screen holds one list at a time instead of
 * three cached ones, and the backend stays the only place that knows what
 * "bloqueada" or "atendida" means. The query is only sent from two characters
 * (RF-21); a one-character search is a typing pause, not an intention.
 */

export interface CallHistoryScreenProps {
  accessToken: string;
  onBack?: () => void;
  /** Spec 004 RF-23: opens the detail of the selected call. */
  onOpenCall?: (callId: number) => void;
}

const HISTORY_FALLBACK = 'No pudimos cargar el historial de llamadas.';
const EMPTY_MESSAGE = 'Todavía no hay llamadas registradas.';
const EMPTY_HINT = 'Cuando alguien te llame usando tu número virtual, aparecerá aquí.';
const FILTERED_HINT = 'Prueba con otro filtro o cambia la búsqueda.';
const SEARCH_PLACEHOLDER = 'Buscar por número o transcripción';
const SEARCH_HINT = 'Escribe al menos 2 caracteres.';
const MIN_SEARCH_LENGTH = 2;
/** A network read per keystroke would be waste; this is the typing pause. */
const SEARCH_DEBOUNCE_MS = 300;

/** RF-19: the five chips, in the order the spec lists them. */
export const HISTORY_FILTER_LABELS: Readonly<Record<CallHistoryCategory, string>> =
  Object.freeze({
    all: 'Todas',
    blocked: 'Bloqueadas',
    answered: 'Atendidas',
    transcribed: 'Transcritas',
    voicemail: 'Buzón',
  });

const STATUS_BADGE_COLORS: Readonly<Record<string, string>> = Object.freeze({
  COMPLETED: '#1a7f37',
  FORWARDED_VOICEMAIL: '#1a7f37',
  FORWARDED_SCREENING: '#1a7f37',
  ANSWERED: '#475467',
  RINGING: '#475467',
  MISSED: '#475467',
  SILENCED_PROFILE: '#b54708',
  ROBOCALL_BLOCKED: '#7a5af8',
  BLOCKED_PREFIX: '#b42318',
  BLOCKED_BLACKLIST: '#b42318',
  REJECTED: '#b42318',
});

const UNKNOWN_STATUS_COLOR = '#475467';

export function statusBadgeColor(status: string): string {
  return STATUS_BADGE_COLORS[status] ?? UNKNOWN_STATUS_COLOR;
}

/**
 * RF-24: the empty state names what is being filtered, so "nothing here" is not
 * mistaken for "nothing was ever recorded".
 */
export function historyEmptyMessage(
  category: CallHistoryCategory,
  query: string,
): string {
  if (query.length > 0) {
    return `No hay llamadas que coincidan con «${query}».`;
  }

  switch (category) {
    case 'blocked':
      return 'No hay llamadas bloqueadas.';
    case 'answered':
      return 'No hay llamadas atendidas.';
    case 'transcribed':
      return 'No hay llamadas con transcripción.';
    case 'voicemail':
      return 'No hay mensajes en el buzón.';
    case 'all':
      return EMPTY_MESSAGE;
  }
}

/**
 * The list request for the current filter.
 *
 * The default chip with no query is the same unparameterized read the screen
 * always made, so the common case has not changed shape.
 */
async function loadHistory(
  accessToken: string,
  category: CallHistoryCategory,
  query: string,
): Promise<CallHistoryItem[]> {
  if (category === 'all' && query.length === 0) {
    return fetchCallHistory(accessToken);
  }
  return fetchCallHistory(accessToken, { category, q: query });
}

export function CallHistoryScreen({ accessToken, onBack, onOpenCall }: CallHistoryScreenProps) {
  const insets = useSafeAreaInsets();
  const [calls, setCalls] = useState<CallHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<CallHistoryCategory>('all');
  const [search, setSearch] = useState('');
  const [settledSearch, setSettledSearch] = useState('');

  /**
   * RF-21: the query only counts from two characters. Debouncing here rather
   * than inside the request keeps the field responsive while the list waits.
   */
  useEffect(() => {
    const trimmed = search.trim();
    const timer = setTimeout(() => setSettledSearch(trimmed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const activeQuery = settledSearch.length >= MIN_SEARCH_LENGTH ? settledSearch : '';

  useEffect(() => {
    let active = true;

    loadHistory(accessToken, category, activeQuery)
      .then((result) => {
        if (!active) return;
        setCalls(result);
        setError(null);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setError(extractApiErrorMessage(failure, HISTORY_FALLBACK));
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [accessToken, category, activeQuery]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await loadHistory(accessToken, category, activeQuery);
      setCalls(result);
      setError(null);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, HISTORY_FALLBACK));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessToken, category, activeQuery]);

  const renderItem: ListRenderItem<CallHistoryItem> = ({ item }) => (
    <Pressable
      testID={`call-row-${item.callId}`}
      accessibilityRole={onOpenCall ? 'button' : undefined}
      disabled={onOpenCall === undefined}
      onPress={() => onOpenCall?.(item.callId)}
      className="mt-2.5 rounded-2xl border border-[#e9e6ee] bg-white p-4 active:bg-[#fbfaff]"
    >
      <View className="flex-row items-center justify-between">
        <Text className="flex-1 text-base font-semibold text-[#11181c]">{item.originNumber}</Text>
        <Text
          testID={`call-row-${item.callId}-badge`}
          className="overflow-hidden rounded-full px-2.5 py-1 text-xs font-semibold text-white"
          style={{ backgroundColor: statusBadgeColor(item.status) }}
        >
          {item.statusLabel}
        </Text>
      </View>
      {/* Spec 007 RF-22: which range rejected the call, right in the row. */}
      {item.blockedRange ? (
        <Text
          testID={`call-row-${item.callId}-blocked-range`}
          className="mt-1.5 text-[13px] font-medium text-[#b42318]"
        >
          {`Bloqueado por prefijo ${item.blockedRange}`}
        </Text>
      ) : null}
      <View className="mt-2 flex-row justify-between">
        <Text testID={`call-row-${item.callId}-time`} className="text-[13px] text-[#5b6472]">
          {formatRelativeCallTime(item.startedAt)}
        </Text>
        <Text testID={`call-row-${item.callId}-duration`} className="text-[13px] text-[#5b6472]">
          {callDurationLabel(item)}
        </Text>
      </View>
    </Pressable>
  );

  const renderFilters = () => (
    <View className="mt-4">
      <TextInput
        testID="call-history-search"
        accessibilityLabel={SEARCH_PLACEHOLDER}
        value={search}
        onChangeText={setSearch}
        placeholder={SEARCH_PLACEHOLDER}
        placeholderTextColor="#8a8695"
        autoCapitalize="none"
        autoCorrect={false}
        className="rounded-2xl border border-[#e9e6ee] bg-white px-4 py-3 text-[15px] text-[#11181c]"
      />
      {search.trim().length > 0 && search.trim().length < MIN_SEARCH_LENGTH ? (
        <Text testID="call-history-search-hint" className="mt-1.5 text-xs text-[#777382]">
          {SEARCH_HINT}
        </Text>
      ) : null}
      <ScrollView
        testID="call-history-filters"
        horizontal
        showsHorizontalScrollIndicator={false}
        className="mt-3"
        contentContainerStyle={{ gap: 8, paddingRight: 8 }}
      >
        {CALL_HISTORY_CATEGORIES.map((key) => {
          const selected = key === category;
          return (
            <Pressable
              key={key}
              testID={`call-history-filter-${key}`}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => setCategory(key)}
              className={`rounded-full border px-3.5 py-1.5 ${
                selected
                  ? 'border-[#6452dd] bg-[#6452dd]'
                  : 'border-[#e3dfec] bg-white active:bg-[#f2f0f8]'
              }`}
            >
              <Text
                className={`text-[13px] font-semibold ${
                  selected ? 'text-white' : 'text-[#5b5568]'
                }`}
              >
                {HISTORY_FILTER_LABELS[key]}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  const renderHeader = () => (
    <View className="px-5 pb-2" style={{ paddingTop: insets.top + 16 }}>
      {onBack ? (
        <Pressable
          testID="call-history-back-button"
          accessibilityRole="button"
          onPress={onBack}
          className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
        >
          <Text className="text-xl text-[#373242]">←</Text>
        </Pressable>
      ) : null}
      <Text className="text-[11px] font-semibold tracking-[0.15em] text-[#777286]">MOSHIMOSHI</Text>
      <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-[#171525]">
        Historial de llamadas
      </Text>
      <Text className="mt-1 text-sm text-[#767282]">Tus llamadas filtradas</Text>
      {renderFilters()}
    </View>
  );

  const renderBody = () => {
    if (loading) {
      return (
        <View className="flex-1 items-center justify-center p-6">
          <ActivityIndicator color="#6452dd" testID="call-history-loading" />
        </View>
      );
    }

    if (error) {
      return (
        <View className="flex-1 items-center justify-center p-6">
          <Text testID="call-history-error" className="text-center text-[15px] text-[#b42318]">
            {error}
          </Text>
          <Pressable
            testID="call-history-retry-button"
            accessibilityRole="button"
            onPress={() => void refresh()}
            className="mt-5 rounded-2xl bg-brand px-7 py-3"
          >
            <Text className="text-[15px] font-semibold text-white">Reintentar</Text>
          </Pressable>
        </View>
      );
    }

    return (
      <FlatList
        testID="call-history-list"
        data={calls}
        keyExtractor={(call) => String(call.callId)}
        renderItem={renderItem}
        className="px-5"
        contentContainerStyle={calls.length === 0 ? { flexGrow: 1, justifyContent: 'center' } : { paddingBottom: 32 }}
        ListEmptyComponent={
          <View testID="call-history-empty" className="items-center px-6">
            <View className="h-16 w-16 items-center justify-center rounded-[23px] bg-[#ece9ff]">
              <Text className="text-2xl">🕐</Text>
            </View>
            <Text
              testID="call-history-empty-message"
              className="mt-5 text-center text-lg font-semibold text-[#11181c]"
            >
              {historyEmptyMessage(category, activeQuery)}
            </Text>
            <Text className="mt-2 max-w-[240px] text-center text-sm leading-6 text-[#777382]">
              {activeQuery.length > 0 || category !== 'all' ? FILTERED_HINT : EMPTY_HINT}
            </Text>
          </View>
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor="#6452dd" />
        }
      />
    );
  };

  return (
    <View className="flex-1 bg-[#f8f7fb]">
      {renderHeader()}
      {renderBody()}
    </View>
  );
}
