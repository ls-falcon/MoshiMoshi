import { useEffect, useRef } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';

import { VOICEMAIL_LABELS } from '@moshimoshi/shared';

import { localVoicemailPath } from '../../api/voicemails';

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
    <View className="flex-1 bg-[#fbfaff] px-5" style={{ paddingTop: insets.top + 16 }}>
      <Pressable
        testID="voicemail-player-back"
        accessibilityRole="button"
        onPress={onBack}
        className="-ml-2 mb-3 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
      >
        <Text className="text-xl text-[#373242]">←</Text>
      </Pressable>

      <Text className="text-[11px] font-semibold tracking-[0.15em] text-[#777286]">
        MENSAJE DE VOZ
      </Text>
      <Text testID="voicemail-player-caller" className="mt-2 text-[26px] font-semibold text-[#171525]">
        {callerNumber || VOICEMAIL_LABELS.unknownCaller}
      </Text>

      <View className="mt-6 rounded-2xl border border-[#e9e6ee] bg-white p-4">
        <Text className="text-xs font-semibold uppercase tracking-wide text-[#777382]">
          Transcripción
        </Text>
        <Text testID="voicemail-player-transcript" className="mt-2 text-sm leading-6 text-[#11181c]">
          {transcript || VOICEMAIL_LABELS.unknownCaller}
        </Text>
      </View>

      <View className="mt-8 flex-row items-center gap-4">
        <Pressable
          testID="voicemail-player-play"
          accessibilityRole="button"
          onPress={toggle}
          className="flex-1 items-center rounded-2xl bg-brand py-4 active:scale-[0.99]"
        >
          <Text className="text-base font-semibold text-white">
            {status.playing ? VOICEMAIL_LABELS.pause : VOICEMAIL_LABELS.play}
          </Text>
        </Pressable>
        <Pressable
          testID="voicemail-player-delete"
          accessibilityRole="button"
          onPress={onDelete}
          className="items-center rounded-2xl bg-[#fee4e2] px-5 py-4 active:scale-[0.99]"
        >
          <Text className="text-base font-semibold text-[#b42318]">{VOICEMAIL_LABELS.delete}</Text>
        </Pressable>
      </View>
    </View>
  );
}
