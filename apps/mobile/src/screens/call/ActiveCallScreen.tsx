import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { WebRtcCallManager } from '../../services/telephony/webrtc-call-manager';

/**
 * Spec 008 RF-6, RF-7, RF-9, RF-11, RF-13, RF-20 and Spec 009 RF-21, RF-22: the
 * live call interface.
 *
 * All copy is Spanish because the user reads it (RF-20); stored statuses stay
 * English.
 *
 * ## The call is not shown as active until it actually is (Spec 009 RF-22)
 *
 * `acceptTakeover` resolves only once the native session reports `connected`. The
 * screen mirrors that: while the connection is being established it renders the
 * connecting state, and the in-call controls appear only after the manager has a
 * live call. This is why the takeover effect owns a `status` rather than deriving
 * "active" from the presence of a call object.
 *
 * ## The duration is measured from the call, not the render
 *
 * RF-6 wants an accurate timer, and a timer that starts when the component mounts
 * drifts on every re-render. It is anchored to `startedAtMs` from the manager and
 * recomputed from that value each tick, so it stays correct across re-renders,
 * backgrounding, and a screen remount.
 *
 * ## Why the screen drives no audio itself
 *
 * Mute, routing, hangup, and the apology-on-failed-connect path are delegated to
 * the manager, which owns the policy and the latency budgets. The screen only
 * reflects state, so the two cannot disagree about what the user is hearing.
 */

export const IN_CALL_LABEL = 'Llamada en curso';
export const CLOSE_LABEL = 'Cerrar';
export const CONNECTING_LABEL = 'Conectando…';

export interface ActiveCallScreenProps {
  manager: WebRtcCallManager;
  /** Short-lived ephemeral credential (Spec 003). Never the master key (RF-4). */
  accessToken: string;
  onClose?: () => void;
}

/** `mm:ss`, counting up without capping at 59 minutes (RF-6). */
export function formatElapsed(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

type CallScreenStatus = 'connecting' | 'active' | 'failed';

export function ActiveCallScreen({
  manager,
  accessToken,
  onClose,
}: ActiveCallScreenProps) {
  const insets = useSafeAreaInsets();
  const activeCall = manager.call;
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState<CallScreenStatus>('connecting');
  const [connectError, setConnectError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void manager.acceptTakeover(
      activeCall?.callControlId ?? '',
      accessToken,
      activeCall?.callerNumber ?? '',
    ).then((result) => {
      if (cancelled) return;
      if (result.connected) {
        setStatus('active');
        setConnectError(null);
      } else {
        // RF-21: the manager asked the backend to apologise and hang up; the
        // screen only reflects that the user's leg never came up.
        setStatus('failed');
        setConnectError(result.message ?? null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [manager, accessToken, activeCall?.callControlId, activeCall?.callerNumber]);

  useEffect(() => {
    if (!activeCall) {
      return undefined;
    }

    const tick = () => {
      // Recomputed from the call's start instant every second, never accumulated,
      // so a missed or duplicated tick cannot make the timer drift.
      setElapsed(Math.floor((Date.now() - activeCall.startedAtMs) / 1000));
    };

    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [activeCall]);

  if (status === 'failed') {
    return (
      <View style={styles.centered}>
        <Text testID="active-call-error" style={styles.error}>
          {connectError}
        </Text>
      </View>
    );
  }

  // RF-22: never present an active call, or its controls, before the connection
  // is established.
  if (status === 'connecting' || !activeCall) {
    return (
      <View style={styles.centered}>
        <Text testID="active-call-connecting" style={styles.number}>
          {CONNECTING_LABEL}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 32 }]}>
      <Text style={styles.title}>{IN_CALL_LABEL}</Text>
      <Text testID="active-call-number" style={styles.number}>
        {activeCall.callerNumber}
      </Text>
      <Text testID="active-call-duration" style={styles.duration}>
        {formatElapsed(elapsed)}
      </Text>

      {manager.banner ? (
        <Text testID="active-call-banner" style={styles.banner}>
          {manager.banner}
        </Text>
      ) : null}

      <View style={styles.controls}>
        <Control
          testID="active-call-mute"
          label={manager.muteLabel}
          active={manager.isMuted}
          onPress={() => void manager.toggleMute()}
        />
        <Control
          testID="active-call-speaker"
          label={manager.speakerLabel}
          active={manager.isSpeakerOn}
          onPress={() => void manager.toggleSpeaker()}
        />
        <Control
          testID="active-call-hangup"
          label={manager.hangupLabel}
          destructive
          onPress={() => void manager.hangUp()}
        />
      </View>

      {onClose ? (
        <Pressable
          testID="active-call-close-button"
          accessibilityRole="button"
          onPress={onClose}
          style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
        >
          <Text style={styles.closeLabel}>{CLOSE_LABEL}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Control({
  testID,
  label,
  active = false,
  destructive = false,
  onPress,
}: {
  testID: string;
  label: string;
  active?: boolean;
  destructive?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.control,
        active && styles.controlActive,
        destructive && styles.controlDestructive,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.controlLabel, destructive && styles.controlLabelDestructive]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', paddingTop: 64, backgroundColor: '#ffffff' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  title: { fontSize: 20, fontWeight: '700', color: '#11181c' },
  number: { fontSize: 30, fontWeight: '600', marginTop: 16, color: '#11181c', fontFamily: 'monospace' },
  duration: { fontSize: 18, marginTop: 8, color: '#5b6472', fontFamily: 'monospace' },
  banner: {
    fontSize: 14,
    color: '#b42318',
    marginTop: 16,
    textAlign: 'center',
    paddingHorizontal: 24,
  },
  controls: { flexDirection: 'row', marginTop: 48, gap: 16 },
  control: {
    paddingVertical: 16,
    paddingHorizontal: 22,
    borderRadius: 999,
    backgroundColor: '#eef2f7',
  },
  controlActive: { backgroundColor: '#cfe0ff' },
  controlDestructive: { backgroundColor: '#fee4e2' },
  controlLabel: { fontSize: 15, fontWeight: '600', color: '#11181c' },
  controlLabelDestructive: { color: '#b42318' },
  pressed: { opacity: 0.7 },
  closeButton: { marginTop: 40, paddingVertical: 10, paddingHorizontal: 18 },
  closeLabel: { fontSize: 15, color: '#5b6472', fontWeight: '600' },
  error: { fontSize: 15, color: '#b42318', textAlign: 'center' },
});