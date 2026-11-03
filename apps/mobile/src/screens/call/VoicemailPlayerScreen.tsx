import { useEffect, useRef } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';

import { VOICEMAIL_LABELS } from '@moshimoshi/shared';

import { localVoicemailPath } from '../../api/voicemails';
import { Text } from '../../components/AppText';

export interface VoicemailPlayerScreenProps {
  voicemailId: number;
  callerNumber: string;
  transcript: string;
  onBack: () => void;
  onDelete: () => void;
  /** Spec 019 RF-13: start playing when opened from the notification. */
  autoPlay?: boolean;
}

export function VoicemailPlayerScreen({
  voicemailId,
  callerNumber,
  transcript,
  onBack,
  onDelete,
  autoPlay = false,
}: VoicemailPlayerScreenProps) {
  const insets = useSafeAreaInsets();
  const player = useAudioPlayer({ uri: localVoicemailPath(voicemailId) });
  const status = useAudioPlayerStatus(player);
  const started = useRef(false);

  useEffect(() => {
    // One attempt per mount: a re-render must not restart the audio.
    if (autoPlay && !started.current) {
      started.current = true;
      player.play();
    }
  }, [autoPlay, player]);

  const toggle = () => {
    if (status.playing) {
      player.pause();
      return;
    }
    player.play();
  };

  return (
    <View className="flex-1 bg-canvas px-5" style={{ paddingTop: insets.top + 16 }}>
      <Pressable
        testID="voicemail-player-back"
        accessibilityRole="button"
        accessibilityLabel="Volver"
        onPress={onBack}
        className="-ml-2 mb-3 h-10 w-10 items-center justify-center rounded-icon active:bg-brand-soft"
      >
        <ArrowLeft size={22} color="#4a4654" strokeWidth={1.75} />
      </Pressable>

      <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
        MENSAJE DE VOZ
      </Text>
      <Text
        testID="voicemail-player-caller"
        className="mt-2 text-[26px] font-semibold leading-tight tracking-[-0.035em] text-ink"
      >
        {callerNumber || VOICEMAIL_LABELS.unknownCaller}
      </Text>

      <View className="mt-6 rounded-card border border-line bg-card p-4">
        <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
          Transcripción
        </Text>
        <Text
          testID="voicemail-player-transcript"
          className="mt-2 text-sm leading-6 text-ink"
        >
          {transcript || VOICEMAIL_LABELS.unknownCaller}
        </Text>
      </View>

      <View className="mt-8 flex-row items-center gap-3">
        <Pressable
          testID="voicemail-player-play"
          accessibilityRole="button"
          onPress={toggle}
          className="min-h-[54px] flex-1 items-center justify-center rounded-button bg-brand active:scale-[0.985]"
        >
          <Text className="text-[15px] font-semibold text-white">
            {status.playing ? VOICEMAIL_LABELS.pause : VOICEMAIL_LABELS.play}
          </Text>
        </Pressable>
        <Pressable
          testID="voicemail-player-delete"
          accessibilityRole="button"
          onPress={onDelete}
          className="min-h-[54px] items-center justify-center rounded-button bg-danger-soft px-5 active:scale-[0.985]"
        >
          <Text className="text-[15px] font-semibold text-danger">{VOICEMAIL_LABELS.delete}</Text>
        </Pressable>
      </View>
    </View>
  );
}
