import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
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
 * Spec 004 RF-12, RF-13, RF-17: the user-facing call log. Restyled to match
 * `figmaPrototipes` (Tailwind via NativeWind v4).
 *
 * Reads `GET /calls` and renders one row per call with the E.164 origin, a
 * relative time, the duration as `mm:ss`, and a colour-coded Spanish status
 * badge. The badge colour is keyed on the internal English status, never on the
 * Spanish copy.
 */

export interface CallHistoryScreenProps {
  accessToken: string;
  onBack?: () => void;
}

const HISTORY_FALLBACK = 'No pudimos cargar el historial de llamadas.';
const EMPTY_MESSAGE = 'Todavía no hay llamadas registradas.';
const EMPTY_HINT = 'Cuando alguien te llame usando tu número virtual, aparecerá aquí.';
const IN_PROGRESS_LABEL = 'En curso';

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
    <View testID={`call-row-${item.callId}`} className="mt-2.5 rounded-2xl border border-[#e9e6ee] bg-white p-4">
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
      <View className="mt-2 flex-row justify-between">
        <Text testID={`call-row-${item.callId}-time`} className="text-[13px] text-[#5b6472]">
          {formatRelativeCallTime(item.startedAt)}
        </Text>
        <Text testID={`call-row-${item.callId}-duration`} className="text-[13px] text-[#5b6472]">
          {callDurationLabel(item)}
        </Text>
      </View>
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
            <Text className="mt-5 text-center text-lg font-semibold text-[#11181c]">
              {EMPTY_MESSAGE}
            </Text>
            <Text className="mt-2 max-w-[240px] text-center text-sm leading-6 text-[#777382]">
              {EMPTY_HINT}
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
