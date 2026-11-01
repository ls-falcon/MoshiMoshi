import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ListRenderItem } from 'react-native';

import { VOICEMAIL_LABELS, isUnread } from '@moshimoshi/shared';
import type { VoicemailSummary } from '@moshimoshi/shared';

import { extractApiErrorMessage } from '../../api/auth';
import {
  downloadVoicemailAudio,
  fetchVoicemails,
  localVoicemailExists,
  markVoicemailRead,
} from '../../api/voicemails';
import { formatRelativeCallTime } from './formatCallTime';

export interface VoicemailInboxScreenProps {
  accessToken: string;
  onBack?: () => void;
  onOpen?: (voicemail: VoicemailSummary) => void;
}

const LOAD_ERROR = 'No pudimos cargar tus mensajes de voz.';
const DOWNLOAD_ERROR = 'No pudimos descargar el mensaje. Puedes reintentar.';

export function VoicemailInboxScreen({
  accessToken,
  onBack,
  onOpen,
}: VoicemailInboxScreenProps) {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<VoicemailSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<number | null>(null);
  /** Bumped after a download so the pending badge disappears without a refetch loop. */
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;

    fetchVoicemails(accessToken)
      .then((result) => {
        if (!active) return;
        setItems(result);
        setError(null);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setError(extractApiErrorMessage(failure, LOAD_ERROR));
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [accessToken, reloadKey]);

  const open = useCallback(
    async (item: VoicemailSummary) => {
      try {
        setDownloading(item.voicemailId);
        // Spec 022 RF-7: opening is what clears the badge; a failed mark is not
        // fatal, the message still plays and the badge simply stays.
        await markVoicemailRead(accessToken, item.voicemailId).catch(() => undefined);
        // RF-10, RF-15: the audio must be local before the player opens. A
        // failure keeps the cloud copy and leaves the pending state visible.
        const local = await localVoicemailExists(item.voicemailId);
        if (!local) {
          await downloadVoicemailAudio(accessToken, item.voicemailId);
        }
        setItems((current) =>
          current.map((entry) =>
            entry.voicemailId === item.voicemailId
              ? { ...entry, readAt: entry.readAt ?? new Date().toISOString() }
              : entry,
          ),
        );
        setReloadKey((current) => current + 1);
        setError(null);
        onOpen?.(item);
      } catch {
        setError(DOWNLOAD_ERROR);
      } finally {
        setDownloading(null);
      }
    },
    [accessToken, onOpen],
  );

  const renderItem: ListRenderItem<VoicemailSummary> = ({ item }) => (
    <Pressable
      testID={`voicemail-row-${item.voicemailId}`}
      accessibilityRole="button"
      onPress={() => void open(item)}
      className="mb-2 rounded-2xl border border-[#e9e6ee] bg-white px-4 py-3 active:bg-[#f6f4fb]"
    >
      <View className="flex-row items-center justify-between">
        <View className="flex-1 flex-row items-center">
          {isUnread(item) ? (
            <View
              testID={`voicemail-row-${item.voicemailId}-unread`}
              accessibilityLabel={VOICEMAIL_LABELS.unread}
              className="mr-2 h-2 w-2 rounded-full bg-brand"
            />
          ) : null}
          <Text className="text-[16px] font-semibold text-[#11181c]">
            {item.callerNumber || VOICEMAIL_LABELS.unknownCaller}
          </Text>
        </View>
        {downloading === item.voicemailId ? (
          <ActivityIndicator color="#6452dd" />
        ) : item.status === 'PENDING_DOWNLOAD' ? (
          <Text className="text-xs font-semibold text-[#b54708]">{VOICEMAIL_LABELS.pending}</Text>
        ) : null}
      </View>
      <Text className="mt-1 text-sm text-[#777382]" numberOfLines={2}>
        {item.excerpt || VOICEMAIL_LABELS.unknownCaller}
      </Text>
      <View className="mt-1 flex-row items-center justify-between">
        {/* Spec 019 RF-14: when the message was received. */}
        <Text testID={`voicemail-row-${item.voicemailId}-time`} className="text-xs text-[#8a8695]">
          {formatRelativeCallTime(item.recordedAt)}
        </Text>
        {item.status === 'PENDING_DOWNLOAD' ? (
          <Text
            testID={`voicemail-row-${item.voicemailId}-retry`}
            className="text-xs font-semibold text-[#b54708]"
          >
            {VOICEMAIL_LABELS.retry}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );

  return (
    <View className="flex-1 bg-[#f8f7fb]" style={{ paddingTop: insets.top + 16 }}>
      <View className="px-5">
        {onBack ? (
          <Pressable
            testID="voicemail-inbox-back"
            accessibilityRole="button"
            onPress={onBack}
            className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
          >
            <Text className="text-xl text-[#373242]">←</Text>
          </Pressable>
        ) : null}
        <Text className="text-[25px] font-semibold text-[#171525]">Mensajes de voz</Text>
      </View>

      {error ? (
        <Text testID="voicemail-inbox-error" className="mx-5 mt-3 text-sm text-[#b42318]">
          {error}
        </Text>
      ) : null}

      {loading ? (
        <View testID="voicemail-inbox-loading" className="flex-1 items-center justify-center">
          <ActivityIndicator color="#6452dd" />
        </View>
      ) : (
        <FlatList
          testID="voicemail-inbox-list"
          data={items}
          keyExtractor={(item) => String(item.voicemailId)}
          renderItem={renderItem}
          className="mt-3 px-5"
          ListEmptyComponent={
            <Text testID="voicemail-inbox-empty" className="mt-12 text-center text-[#777382]">
              {VOICEMAIL_LABELS.empty}
            </Text>
          }
        />
      )}
    </View>
  );
}
