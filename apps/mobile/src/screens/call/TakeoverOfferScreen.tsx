import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ANSWER_ACTION_LABELS } from '@moshimoshi/shared';

import type { ActiveCallTakeoverPayload } from '../../modules/telecom/call-intent';

/**
 * Spec 009 RF-10, RF-25: the incoming offer presented when a screened call is
 * routed to the user.
 *
 * The backend offers the call over the realtime channel (and, once point 7 lands,
 * as a high-priority push). Both paths converge on the same
 * `ActiveCallTakeoverPayload`, so this screen is written once and knows nothing
 * about how it was woken.
 *
 * The two action labels come from `ANSWER_ACTION_LABELS` in `@moshimoshi/shared`,
 * so "Contestar" and "Rechazar" are defined in exactly one place for both
 * platforms (RF-25). The screen owns no policy: answering and declining are both
 * delegated, and the 15-second deadline (RF-8, RF-24) is enforced server-side.
 */

export const INCOMING_CALL_LABEL = 'Llamada entrante';

export interface TakeoverOfferScreenProps {
  offer: ActiveCallTakeoverPayload;
  onAnswer: () => void;
  onDecline: () => void;
}

export function TakeoverOfferScreen({ offer, onAnswer, onDecline }: TakeoverOfferScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View testID="takeover-offer" style={[styles.container, { paddingTop: insets.top + 48 }]}>
      <Text style={styles.heading}>{INCOMING_CALL_LABEL}</Text>
      <Text testID="takeover-offer-number" style={styles.number}>
        {offer.callerNumber}
      </Text>

      <View style={styles.actions}>
        <OfferAction
          testID="takeover-offer-decline"
          label={ANSWER_ACTION_LABELS.decline}
          destructive
          onPress={onDecline}
        />
        <OfferAction
          testID="takeover-offer-answer"
          label={ANSWER_ACTION_LABELS.answer}
          onPress={onAnswer}
        />
      </View>
    </View>
  );
}

function OfferAction({
  testID,
  label,
  destructive = false,
  onPress,
}: {
  testID: string;
  label: string;
  destructive?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        destructive ? styles.actionDecline : styles.actionAnswer,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.actionLabel, destructive && styles.actionLabelDecline]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 24,
    backgroundColor: '#ffffff',
  },
  heading: { fontSize: 18, fontWeight: '600', color: '#5b6472' },
  number: {
    fontSize: 28,
    fontWeight: '700',
    color: '#11181c',
    marginTop: 12,
    fontFamily: 'monospace',
  },
  actions: { flexDirection: 'row', marginTop: 64, gap: 24 },
  action: {
    minWidth: 128,
    alignItems: 'center',
    paddingVertical: 18,
    paddingHorizontal: 24,
    borderRadius: 999,
  },
  actionAnswer: { backgroundColor: '#1f6feb' },
  actionDecline: { backgroundColor: '#fee4e2' },
  actionLabel: { fontSize: 16, fontWeight: '700', color: '#ffffff' },
  actionLabelDecline: { color: '#b42318' },
  pressed: { opacity: 0.7 },
});
