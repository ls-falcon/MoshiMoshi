import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ListRenderItem } from 'react-native';
import { ArrowLeft, Mic } from 'lucide-react-native';

import { VOICEMAIL_LABELS, isUnread } from '@moshimoshi/shared';
import type { VoicemailSummary } from '@moshimoshi/shared';

import { extractApiErrorMessage } from '../../api/auth';
import {
  downloadVoicemailAudio,
  fetchVoicemails,
  localVoicemailExists,
  markVoicemailRead,
} from '../../api/voicemails';
import { Text } from '../../components/AppText';
import { downloadPendingVoicemails } from '../../services/voicemails/voicemail-downloads';
import { formatRelativeCallTime } from './formatCallTime';

export interface VoicemailInboxScreenProps {
  accessToken: string;
  onBack?: () => void;
  onOpen?: (voicemail: VoicemailSummary) => void;
}

const LOAD_ERROR = 'No pudimos cargar tus mensajes de voz.';
const DOWNLOAD_ERROR = 'No pudimos descargar el mensaje. Puedes reintentar.';
const EMPTY_HINT = 'Cuando alguien deje un mensaje en tu buzón, aparecerá aquí.';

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

        // Spec 019 RF-13: the audio is pulled in the background instead of
        // waiting for the user to tap the row. A failed sweep leaves every row
        // pending, so the retry action still works.
        void downloadPendingVoicemails(accessToken)
          .then((downloadedIds) => {
            if (!active || downloadedIds.length === 0) {
              return;
            }
            setItems((current) =>
              current.map((entry) =>
                downloadedIds.includes(entry.voicemailId)
                  ? { ...entry, status: 'AVAILABLE' }
                  : entry,
              ),
            );
          })
          .catch(() => undefined);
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

  const retry = () => {
    setLoading(true);
    setError(null);
    setReloadKey((current) => current + 1);
  };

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
      className="mb-2 rounded-card border border-line bg-card px-4 py-3 active:bg-surface"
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
          <Text className="text-base font-semibold text-ink">
            {item.callerNumber || VOICEMAIL_LABELS.unknownCaller}
          </Text>
        </View>
        {downloading === item.voicemailId ? (
          <ActivityIndicator color="#6452dd" />
        ) : item.status === 'PENDING_DOWNLOAD' ? (
          <Text className="text-xs font-semibold text-warning">{VOICEMAIL_LABELS.pending}</Text>
        ) : null}
      </View>
      <Text className="mt-1 text-sm text-muted" numberOfLines={2}>
        {item.excerpt || VOICEMAIL_LABELS.unknownCaller}
      </Text>
      <View className="mt-1 flex-row items-center justify-between">
        {/* Spec 019 RF-14: when the message was received. */}
        <Text testID={`voicemail-row-${item.voicemailId}-time`} className="text-xs text-muted">
          {formatRelativeCallTime(item.recordedAt)}
        </Text>
        {item.status === 'PENDING_DOWNLOAD' ? (
          <Text
            testID={`voicemail-row-${item.voicemailId}-retry`}
            className="text-xs font-semibold text-warning"
          >
            {VOICEMAIL_LABELS.retry}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );

  return (
    <View className="flex-1 bg-canvas" style={{ paddingTop: insets.top + 16 }}>
      <View className="px-5">
        {onBack ? (
          <Pressable
            testID="voicemail-inbox-back"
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
          Mensajes de voz
        </Text>
      </View>

      {error ? (
        <View className="mx-5 mt-3">
          <Text testID="voicemail-inbox-error" className="text-sm text-danger">
            {error}
          </Text>
          <Pressable
            testID="voicemail-inbox-retry-button"
            accessibilityRole="button"
            onPress={retry}
            className="mt-2 min-h-[44px] self-start justify-center rounded-button bg-brand px-5 active:scale-[0.985]"
          >
            <Text className="text-sm font-semibold text-white">Reintentar</Text>
          </Pressable>
        </View>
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
          contentContainerStyle={
            items.length === 0 ? { flexGrow: 1, justifyContent: 'center' } : { paddingBottom: 24 }
          }
          ListEmptyComponent={
            <View testID="voicemail-inbox-empty" className="items-center px-6">
              <View className="h-16 w-16 items-center justify-center rounded-empty bg-brand-soft">
                <Mic size={26} color="#6452dd" strokeWidth={1.75} />
              </View>
              <Text className="mt-5 text-center text-lg font-semibold text-ink">
                {VOICEMAIL_LABELS.empty}
              </Text>
              <Text className="mt-2 max-w-[260px] text-center text-sm leading-6 text-muted">
                {EMPTY_HINT}
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}
