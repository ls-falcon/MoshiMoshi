import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  ANSWER_ACTION_LABELS,
  CARRIER_LABELS,
  NAME_MATCH_LABELS,
  QUICK_REPLIES,
  RISK_LEVEL_LABELS,
  SPEECH_MAX_LENGTH,
  deepfakeLabel,
} from '@moshimoshi/shared';
import type { QuickReply } from '@moshimoshi/shared';

import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';

/**
 * The screening surface (Spec 009 RF-10; Specs 018, 020, 021).
 *
 * The main decision is Answer / Decline / Mailbox. On top of that, Spec 021 lets
 * the user make the assistant say something while the caller waits, and Spec 006
 * adds the carrier's voice verdict once it arrives.
 */

const INCOMING_CALL_LABEL = 'Llamada entrante';
const SPEECH_ERROR = 'No pudimos reproducir la frase.';

export interface TakeoverOfferScreenProps {
  offer: ActiveCallTakeoverPayload;
  onAnswer: () => void;
  onDecline: () => void;
  onVoicemail: () => void;
  /** Spec 021: undefined when no screening session can accept a phrase. */
  onSpeak?: (request: { quickReplyId?: string; text?: string }) => Promise<void>;
}

export function TakeoverOfferScreen({
  offer,
  onAnswer,
  onDecline,
  onVoicemail,
  onSpeak,
}: TakeoverOfferScreenProps) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const speak = useCallback(
    async (request: { quickReplyId?: string; text?: string }, label: string) => {
      if (onSpeak === undefined) {
        return;
      }
      setSending(true);
      setError(null);
      try {
        await onSpeak(request);
        setSent(label);
        setDraft('');
      } catch {
        setError(SPEECH_ERROR);
      } finally {
        setSending(false);
      }
    },
    [onSpeak],
  );

  const sendText = useCallback(() => {
    const text = draft.trim();
    if (text.length === 0 || text.length > SPEECH_MAX_LENGTH) {
      return;
    }
    void speak({ text }, text);
  }, [draft, speak]);

  return (
    <ScrollView
      testID="takeover-offer"
      className="flex-1 bg-white"
      contentContainerStyle={{
        paddingHorizontal: 24,
        paddingTop: insets.top + 32,
        paddingBottom: insets.bottom + 24,
      }}
    >
      <Text className="text-lg font-semibold text-[#5b6472]">{INCOMING_CALL_LABEL}</Text>
      <Text testID="takeover-offer-number" className="mt-3 text-[28px] font-bold text-[#11181c]">
        {offer.callerNumber}
      </Text>

      {offer.callerIdentity ? (
        <View testID="caller-identity-panel" className="mt-4 w-full rounded-2xl border border-[#e9e6ee] bg-[#f8f7fb] p-4">
          <Text className="text-sm text-[#5b6472]">
            {`Operador: ${offer.callerIdentity.carrier ?? 'Desconocido'}`}
          </Text>
          <Text className="mt-1 text-sm text-[#5b6472]">
            {`Tipo de línea: ${CARRIER_LABELS[offer.callerIdentity.lineType] ?? 'Desconocido'}`}
          </Text>
          <View className="mt-2 flex-row items-center">
            <View
              testID="risk-indicator"
              className={`h-3 w-3 rounded-full ${
                offer.callerIdentity.riskLevel === 'LOW'
                  ? 'bg-[#12b76a]'
                  : offer.callerIdentity.riskLevel === 'MEDIUM'
                  ? 'bg-[#f79009]'
                  : 'bg-[#f04438]'
              }`}
            />
            <Text className="ml-2 text-sm font-semibold text-[#11181c]">
              {`Riesgo: ${RISK_LEVEL_LABELS[offer.callerIdentity.riskLevel] ?? 'Desconocido'}`}
            </Text>
          </View>
        </View>
      ) : null}

      {offer.nameMatch && !offer.directRing ? (
        <Text
          testID="screening-name-match"
          className={`mt-3 text-sm font-semibold ${
            offer.nameMatch === 'MATCH' ? 'text-[#12b76a]' : 'text-[#b54708]'
          }`}
        >
          {NAME_MATCH_LABELS[offer.nameMatch]}
        </Text>
      ) : null}

      {offer.deepfake ? (
        <Text
          testID="screening-deepfake"
          className={`mt-3 text-sm font-semibold ${
            offer.deepfake.result === 'fake' ? 'text-[#b42318]' : 'text-[#5b6472]'
          }`}
        >
          {deepfakeLabel(offer.deepfake)}
        </Text>
      ) : null}

      {offer.transcript && !offer.directRing ? (
        <View
          testID="screening-transcript"
          className="mt-3 w-full rounded-2xl border border-[#e9e6ee] bg-[#f8f7fb] p-4"
        >
          <Text className="text-xs font-semibold uppercase tracking-wide text-[#777382]">
            Motivo de la llamada
          </Text>
          <Text className="mt-2 text-sm text-[#11181c]">{offer.transcript}</Text>
        </View>
      ) : null}

      {onSpeak !== undefined && !offer.directRing ? (
        <View testID="screening-speech" className="mt-4 w-full">
          <View className="flex-row gap-2">
            {QUICK_REPLIES.map((reply: QuickReply) => (
              <Pressable
                key={reply.id}
                testID={`screening-quick-${reply.id}`}
                accessibilityRole="button"
                disabled={sending}
                onPress={() => void speak({ quickReplyId: reply.id }, reply.text)}
                className="flex-1 items-center rounded-2xl border border-[#e9e6ee] bg-[#f8f7fb] px-3 py-3 active:opacity-70"
              >
                <Text className="text-xs font-semibold text-[#373242]" numberOfLines={2}>
                  {reply.text}
                </Text>
              </Pressable>
            ))}
          </View>

          <View className="mt-2 flex-row items-center gap-2">
            <TextInput
              testID="screening-speech-input"
              value={draft}
              onChangeText={setDraft}
              maxLength={SPEECH_MAX_LENGTH}
              placeholder="Escribe lo que dirá el asistente"
              placeholderTextColor="#9a96a8"
              className="flex-1 rounded-2xl border border-[#e9e6ee] bg-white px-4 py-3 text-sm text-[#11181c]"
            />
            <Pressable
              testID="screening-speech-send"
              accessibilityRole="button"
              disabled={sending || draft.trim().length === 0}
              onPress={sendText}
              className="rounded-2xl bg-brand px-4 py-3 active:opacity-80"
            >
              {sending ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text className="text-sm font-semibold text-white">Enviar</Text>
              )}
            </Pressable>
          </View>

          {sent ? (
            <Text testID="screening-speech-sent" className="mt-2 text-xs text-[#5b6472]">
              {`Enviado: ${sent}`}
            </Text>
          ) : null}
          {error ? (
            <Text testID="screening-speech-error" className="mt-2 text-xs text-[#b42318]">
              {error}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View className="mt-8 w-full gap-3">
        <OfferAction
          testID="takeover-offer-answer"
          label={ANSWER_ACTION_LABELS.answer}
          variant="primary"
          onPress={onAnswer}
        />
        <View className="flex-row gap-3">
          <OfferAction
            testID="takeover-offer-voicemail"
            label={ANSWER_ACTION_LABELS.voicemail}
            variant="neutral"
            onPress={onVoicemail}
          />
          <OfferAction
            testID="takeover-offer-decline"
            label={ANSWER_ACTION_LABELS.decline}
            variant="destructive"
            onPress={onDecline}
          />
        </View>
      </View>
    </ScrollView>
  );
}

const ACTION_VARIANTS = {
  primary: 'bg-[#1f6feb]',
  neutral: 'bg-[#f8f7fb] border border-[#e9e6ee]',
  destructive: 'bg-[#fee4e2]',
} as const;

const ACTION_TEXT_VARIANTS = {
  primary: 'text-white',
  neutral: 'text-[#373242]',
  destructive: 'text-[#b42318]',
} as const;

function OfferAction({
  testID,
  label,
  variant,
  onPress,
}: {
  testID: string;
  label: string;
  variant: keyof typeof ACTION_VARIANTS;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className={`flex-1 items-center rounded-full px-6 py-[18px] active:opacity-70 ${ACTION_VARIANTS[variant]}`}
    >
      <Text className={`text-base font-bold ${ACTION_TEXT_VARIANTS[variant]}`}>
        {label}
      </Text>
    </Pressable>
  );
}
