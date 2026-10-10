import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { ListRenderItem } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatCallDuration } from '@moshimoshi/shared';
import type { CallHistoryItem } from '@moshimoshi/shared';

import { extractApiErrorMessage } from '../../api/auth';
import { fetchCallHistory } from '../../api/calls';
import { formatRelativeCallTime } from './formatCallTime';

/**
 * Spec 004 RF-12, RF-13, RF-17: the user-facing call log.
 *
 * Reads `GET /calls` and renders one row per call with the E.164 origin, a
 * relative time, the duration as `mm:ss`, and a colour-coded Spanish status
 * badge. The badge colour is keyed on the internal English status, never on the
 * Spanish copy, so a translated label cannot change the semantics a colour is
 * communicating.
 *
 * This screen is a viewer: it never decides a call's outcome. The verdict is
 * already in the record by the time it renders.
 */

export interface CallHistoryScreenProps {
  /** Short-lived access token; the API derives the caller's identity from it. */
  accessToken: string;
  onBack?: () => void;
}

const HISTORY_FALLBACK = 'No pudimos cargar el historial de llamadas.';
const EMPTY_MESSAGE = 'Todavía no hay llamadas registradas.';
const EMPTY_HINT = 'Cuando alguien te llame usando tu número virtual, aparecerá aquí.';
const IN_PROGRESS_LABEL = 'En curso';

/**
 * Colour per verdict. Green is a normal completed call; amber means the filter
 * silenced it; red means it was actively blocked; violet is a robocall verdict;
 * slate covers the transient states (ringing, answered, missed).
 */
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

/** A call with no end instant is still ringing, so it has no duration to show. */
export function callDurationLabel(call: CallHistoryItem): string {
  return call.endedAt === null ? IN_PROGRESS_LABEL : formatCallDuration(call.durationSeconds);
}

export function CallHistoryScreen({ accessToken, onBack }: CallHistoryScreenProps) {
  const insets = useSafeAreaInsets();
  const [calls, setCalls] = useState<CallHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mount load. The state updates live inside the `.then`/`.catch` callbacks of
  // the fetch promise rather than being invoked synchronously in the effect body,
  // so mounting does not cascade a synchronous re-render. The `active` guard
  // drops a response that arrives after unmount, so no setState runs on an
  // unmounted component.
  useEffect(() => {
    let active = true;

    fetchCallHistory(accessToken)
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
  }, [accessToken]);

  /** User-driven reload from pull-to-refresh or the retry button. */
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await fetchCallHistory(accessToken);
      setCalls(result);
      setError(null);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, HISTORY_FALLBACK));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessToken]);

  const renderItem: ListRenderItem<CallHistoryItem> = ({ item }) => (
    <View testID={`call-row-${item.callId}`} style={styles.row}>
      <View style={styles.rowHeader}>
        <Text style={styles.origin}>{item.originNumber}</Text>
        <Text
          testID={`call-row-${item.callId}-badge`}
          style={[styles.badge, { backgroundColor: statusBadgeColor(item.status) }]}
        >
          {item.statusLabel}
        </Text>
      </View>
      <View style={styles.rowMeta}>
        <Text testID={`call-row-${item.callId}-time`} style={styles.meta}>
          {formatRelativeCallTime(item.startedAt)}
        </Text>
        <Text testID={`call-row-${item.callId}-duration`} style={styles.meta}>
          {callDurationLabel(item)}
        </Text>
      </View>
    </View>
  );

  const renderHeader = () => (
    <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
      {onBack ? (
        <Pressable
          testID="call-history-back-button"
          accessibilityRole="button"
          onPress={onBack}
          style={styles.backButton}
        >
          <Text style={styles.backLabel}>Volver</Text>
        </Pressable>
      ) : null}
      <Text style={styles.title}>Historial de llamadas</Text>
    </View>
  );

  const renderBody = () => {
    if (loading) {
      return (
        <View style={styles.centeredBody}>
          <ActivityIndicator color="#1f6feb" testID="call-history-loading" />
        </View>
      );
    }

    if (error) {
      return (
        <View style={styles.centeredBody}>
          <Text testID="call-history-error" style={styles.error}>
            {error}
          </Text>
          <Pressable
            testID="call-history-retry-button"
            accessibilityRole="button"
            onPress={() => void refresh()}
            style={styles.retryButton}
          >
            <Text style={styles.retryLabel}>Reintentar</Text>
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
        contentContainerStyle={calls.length === 0 ? styles.emptyContent : styles.listContent}
        ListEmptyComponent={
          <View testID="call-history-empty" style={styles.empty}>
            <Text style={styles.emptyTitle}>{EMPTY_MESSAGE}</Text>
            <Text style={styles.emptyHint}>{EMPTY_HINT}</Text>
          </View>
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            tintColor="#1f6feb"
          />
        }
      />
    );
  };

  return (
    <View style={styles.screen}>
      {renderHeader()}
      {renderBody()}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f5f7fa' },
  centeredBody: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
  },
  backButton: { paddingVertical: 8, paddingRight: 12 },
  backLabel: { fontSize: 15, color: '#1f6feb', fontWeight: '600' },
  title: { flex: 1, fontSize: 24, fontWeight: '700', color: '#11181c' },
  listContent: { paddingHorizontal: 16, paddingBottom: 32 },
  emptyContent: { flexGrow: 1, justifyContent: 'center' },
  row: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#e4e8ee',
  },
  rowHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  origin: { flex: 1, fontSize: 16, fontWeight: '600', color: '#11181c' },
  badge: {
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    fontSize: 12,
    fontWeight: '600',
    color: '#ffffff',
  },
  rowMeta: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  meta: { fontSize: 13, color: '#5b6472' },
  empty: { alignItems: 'center', paddingHorizontal: 24 },
  emptyTitle: { fontSize: 16, fontWeight: '600', color: '#11181c' },
  emptyHint: { fontSize: 13, color: '#8a94a6', marginTop: 8, textAlign: 'center' },
  error: { fontSize: 15, color: '#b42318', textAlign: 'center', marginTop: 16 },
  retryButton: {
    marginTop: 20,
    paddingVertical: 12,
    paddingHorizontal: 28,
    borderRadius: 10,
    backgroundColor: '#1f6feb',
  },
  retryLabel: { color: '#ffffff', fontSize: 15, fontWeight: '600' },
});