import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PhoneIncoming } from 'lucide-react-native';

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

import { extractApiErrorMessage } from '../../api/auth';
import { Text } from '../../components/AppText';
import { TextInput } from '../../components/AppTextInput';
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
const AWAITING_REPLY_LABEL = 'Esperando la respuesta del llamante…';

const RISK_DOT_CLASS: Readonly<Record<string, string>> = Object.freeze({
  LOW: 'bg-success',
  MEDIUM: 'bg-warning',
  HIGH: 'bg-danger',
});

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
  /**
   * Spec 021 RF-9: after a phrase, the next one waits for the caller to reply.
   * The server enforces it; this only avoids a 409 the user cannot act on.
   */
  const [awaitingReply, setAwaitingReply] = useState(false);
  const transcriptAtSend = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!awaitingReply) {
      return;
    }
    // The caller's reply reaches this screen as a new transcript fragment.
    if (offer.transcript !== transcriptAtSend.current) {
      setAwaitingReply(false);
    }
  }, [awaitingReply, offer.transcript]);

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
        transcriptAtSend.current = offer.transcript;
        setAwaitingReply(true);
      } catch (failure) {
        // The 409 for the name stage or a pending reply carries the reason the
        // user needs, so it is shown instead of the generic failure.
        setError(extractApiErrorMessage(failure, SPEECH_ERROR));
      } finally {
        setSending(false);
      }
    },
    [offer.transcript, onSpeak],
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
      className="flex-1 bg-canvas"
      contentContainerStyle={{
        paddingHorizontal: 20,
        paddingTop: insets.top + 24,
        paddingBottom: insets.bottom + 24,
      }}
    >
      <View className="flex-row items-center gap-2">
        <View className="h-8 w-8 items-center justify-center rounded-icon bg-brand-soft">
          <PhoneIncoming size={18} color="#5b49d1" strokeWidth={1.75} />
        </View>
        <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
          {INCOMING_CALL_LABEL}
        </Text>
      </View>

      <Text
        testID="takeover-offer-number"
        className="mt-3 text-[32px] font-semibold leading-tight tracking-[-0.04em] text-ink"
      >
        {offer.callerNumber}
      </Text>

      {offer.callerIdentity ? (
        <View
          testID="caller-identity-panel"
          className="mt-4 rounded-card border border-line bg-card p-4"
        >
          <Text className="text-sm text-secondary">
            {`Operador: ${offer.callerIdentity.carrier ?? 'Desconocido'}`}
          </Text>
          <Text className="mt-1 text-sm text-secondary">
            {`Tipo de línea: ${CARRIER_LABELS[offer.callerIdentity.lineType] ?? 'Desconocido'}`}
          </Text>
          <View className="mt-2 flex-row items-center">
            <View
              testID="risk-indicator"
              className={`h-2.5 w-2.5 rounded-full ${
                RISK_DOT_CLASS[offer.callerIdentity.riskLevel] ?? 'bg-muted'
              }`}
            />
            <Text className="ml-2 text-sm font-semibold text-ink">
              {`Riesgo: ${RISK_LEVEL_LABELS[offer.callerIdentity.riskLevel] ?? 'Desconocido'}`}
            </Text>
          </View>
        </View>
      ) : null}

      {offer.nameMatch && !offer.directRing ? (
        <Text
          testID="screening-name-match"
          className={`mt-3 text-sm font-semibold ${
            offer.nameMatch === 'MATCH' ? 'text-success' : 'text-warning'
          }`}
        >
          {NAME_MATCH_LABELS[offer.nameMatch]}
        </Text>
      ) : null}

      {offer.deepfake ? (
        <Text
          testID="screening-deepfake"
          className={`mt-3 text-sm font-semibold ${
            offer.deepfake.result === 'fake' ? 'text-danger' : 'text-secondary'
          }`}
        >
          {deepfakeLabel(offer.deepfake)}
        </Text>
      ) : null}

      {offer.transcript && !offer.directRing ? (
        <View
          testID="screening-transcript"
          className="mt-3 rounded-card border border-line bg-card p-4"
        >
          <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
            Motivo de la llamada
          </Text>
          <Text className="mt-2 text-sm leading-6 text-ink">{offer.transcript}</Text>
        </View>
      ) : null}

      {/*
        Spec 021: the phrase controls are shown for every screening offer.
        `directRing` is the only exclusion — a direct-ring call has no assistant.
        The name result is deliberately not a condition: an offer opened from the
        notification carries only the caller id, the number and the start instant,
        and every real offer exists after the name stage anyway (the backend
        provisions it once the name is resolved). Spec 021 RF-22 is enforced by the
        speech endpoint, which refuses while the name question is still open.
      */}
      {onSpeak !== undefined && !offer.directRing ? (
        <View testID="screening-speech" className="mt-4">
          <View className="flex-row gap-2">
            {QUICK_REPLIES.map((reply: QuickReply) => (
              <Pressable
                key={reply.id}
                testID={`screening-quick-${reply.id}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: sending || awaitingReply }}
                disabled={sending || awaitingReply}
                onPress={() => void speak({ quickReplyId: reply.id }, reply.text)}
                className="flex-1 items-center justify-center rounded-small border border-line bg-card px-3 py-3 active:bg-surface"
              >
                <Text className="text-xs font-semibold text-body" numberOfLines={2}>
                  {reply.text}
                </Text>
              </Pressable>
            ))}
          </View>

          <View className="mt-2 flex-row items-center gap-2">
            <TextInput
              testID="screening-speech-input"
              accessibilityLabel="Frase para el asistente"
              value={draft}
              onChangeText={setDraft}
              maxLength={SPEECH_MAX_LENGTH}
              placeholder="Escribe lo que dirá el asistente"
              placeholderTextColor="#6f6a7a"
              className="flex-1 rounded-input border border-line-strong bg-card px-4 py-3 text-sm text-ink"
            />
            <Pressable
              testID="screening-speech-send"
              accessibilityRole="button"
              accessibilityState={{
                disabled: sending || awaitingReply || draft.trim().length === 0,
              }}
              disabled={sending || awaitingReply || draft.trim().length === 0}
              onPress={sendText}
              className={`rounded-input px-4 py-3 active:scale-[0.985] ${
                sending || awaitingReply || draft.trim().length === 0
                  ? 'bg-brand-soft'
                  : 'bg-brand'
              }`}
            >
              {sending ? (
                <ActivityIndicator color="#6452dd" />
              ) : (
                <Text
                  className={`text-sm font-semibold ${
                    awaitingReply || draft.trim().length === 0
                      ? 'text-body'
                      : 'text-white'
                  }`}
                >
                  Enviar
                </Text>
              )}
            </Pressable>
          </View>

          {awaitingReply ? (
            <Text testID="screening-speech-waiting" className="mt-2 text-xs text-muted">
              {AWAITING_REPLY_LABEL}
            </Text>
          ) : null}

          {sent ? (
            <Text testID="screening-speech-sent" className="mt-2 text-xs text-muted">
              {`Enviado: ${sent}`}
            </Text>
          ) : null}
          {error ? (
            <Text testID="screening-speech-error" className="mt-2 text-xs text-danger">
              {error}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View className="mt-8 gap-3">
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
  primary: 'bg-brand',
  neutral: 'border border-line-strong bg-card',
  destructive: 'bg-danger-soft',
} as const;

const ACTION_TEXT_VARIANTS = {
  primary: 'text-white',
  neutral: 'text-body',
  destructive: 'text-danger',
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
      className={`min-h-[54px] flex-1 items-center justify-center rounded-button px-6 active:scale-[0.985] ${ACTION_VARIANTS[variant]}`}
    >
      <Text className={`text-[15px] font-semibold ${ACTION_TEXT_VARIANTS[variant]}`}>{label}</Text>
    </Pressable>
  );
}
