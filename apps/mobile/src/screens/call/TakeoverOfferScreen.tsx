import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  ANSWER_ACTION_LABELS,
  CARRIER_LABELS,
  NAME_MATCH_LABELS,
  RISK_LEVEL_LABELS,
  deepfakeLabel,
} from '@moshimoshi/shared';

import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';

/**
 * Spec 009 RF-10, RF-25: the incoming offer presented when a screened call is
 * routed to the user. Restyled to match `figmaPrototipes` (Tailwind via
 * NativeWind v4).
 *
 * The backend offers the call over the realtime channel (and as a high-priority
 * push). Both paths converge on the same `ActiveCallTakeoverPayload`, so this
 * screen knows nothing about how it was woken. The action labels come from
 * `ANSWER_ACTION_LABELS` in `@moshimoshi/shared`, so "Contestar", "Rechazar" and
 * "Enviar a buzón" are defined in exactly one place for both platforms (RF-25;
 * Spec 019 RF-2). The screen owns no policy: answering, declining and the mailbox
 * handoff are all delegated, and the 15-second deadline (RF-8, RF-24) is enforced
 * server-side. An expired offer goes to the mailbox too, so this surface can
 * simply stop drawing.
 */

export const INCOMING_CALL_LABEL = 'Llamada entrante';

export interface TakeoverOfferScreenProps {
  offer: ActiveCallTakeoverPayload;
  onAnswer: () => void;
  onDecline: () => void;
  onVoicemail: () => void;
}

export function TakeoverOfferScreen({
  offer,
  onAnswer,
  onDecline,
  onVoicemail,
}: TakeoverOfferScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      testID="takeover-offer"
      className="flex-1 items-center bg-white px-6"
      style={{ paddingTop: insets.top + 48 }}
    >
      <Text className="text-lg font-semibold text-[#5b6472]">{INCOMING_CALL_LABEL}</Text>
      <Text testID="takeover-offer-number" className="mt-3 text-[28px] font-bold text-[#11181c]">
        {offer.callerNumber}
      </Text>

      {offer.callerIdentity ? (
        <View testID="caller-identity-panel" className="mt-6 w-full rounded-2xl border border-[#e9e6ee] bg-[#f8f7fb] p-4">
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
          className={`mt-4 text-sm font-semibold ${
            offer.nameMatch === 'MATCH' ? 'text-[#12b76a]' : 'text-[#b54708]'
          }`}
        >
          {NAME_MATCH_LABELS[offer.nameMatch]}
        </Text>
      ) : null}

      {offer.deepfake ? (
        <Text
          testID="screening-deepfake"
          className={`mt-4 text-sm font-semibold ${
            offer.deepfake.result === 'fake' ? 'text-[#b42318]' : 'text-[#5b6472]'
          }`}
        >
          {deepfakeLabel(offer.deepfake)}
        </Text>
      ) : null}

      {offer.transcript && !offer.directRing ? (
        <View
          testID="screening-transcript"
          className="mt-4 w-full rounded-2xl border border-[#e9e6ee] bg-[#f8f7fb] p-4"
        >
          <Text className="text-xs font-semibold uppercase tracking-wide text-[#777382]">
            Motivo de la llamada
          </Text>
          <Text className="mt-2 text-sm text-[#11181c]">{offer.transcript}</Text>
        </View>
      ) : null}

      <View className="mt-16 w-full gap-3">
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
    </View>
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
