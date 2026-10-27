import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  CONNECT_FAILED_MESSAGE,
  type WebRtcCallManager,
} from '../../services/telephony/webrtc-call-manager';

/**
 * Spec 008 RF-6, RF-7, RF-9, RF-11, RF-13, RF-20 and Spec 009 RF-21, RF-22: the
 * live call interface. Restyled to match `figmaPrototipes` (Tailwind via
 * NativeWind v4).
 *
 * All copy is Spanish because the user reads it (RF-20); stored statuses stay
 * English.
 *
 * The call is not shown as active until it actually is (Spec 009 RF-22):
 * `acceptTakeover` resolves only once the native session reports `connected`, so
 * the in-call controls appear only after the manager has a live call. The
 * duration is anchored to `startedAtMs` from the manager and recomputed from that
 * value each tick, so it stays correct across re-renders and remounts.
 */

export const IN_CALL_LABEL = 'Llamada en curso';
export const CLOSE_LABEL = 'Cerrar';
export const CONNECTING_LABEL = 'Conectando…';
export const CALL_ENDED_LABEL = 'Llamada finalizada';

export interface ActiveCallOffer {
  callControlId: string;
  callerNumber: string;
}

export interface ActiveCallScreenProps {
  manager: WebRtcCallManager;
  /**
   * The offer the screen was opened for. Kept separately from `manager.call`
   * because a failed connect clears the manager's offer, and reading the id
   * back from there would send an empty `call_control_id` to the API (a 404
   * instead of the real error).
   */
  offer: ActiveCallOffer;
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

export function ActiveCallScreen({ manager, offer, onClose }: ActiveCallScreenProps) {
  const insets = useSafeAreaInsets();
  const activeCall = manager.call;
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState<CallScreenStatus>('connecting');
  const [connectError, setConnectError] = useState<string | null>(null);
  const [, setManagerRevision] = useState(0);

  useEffect(
    () => manager.subscribe(() => setManagerRevision((revision) => revision + 1)),
    [manager],
  );

  useEffect(() => {
    let cancelled = false;

    // Spec 014: the Answer POST is consent only — no leg, no credential. The
    // backend dials the device's own WebRTC identity; the session adopts the
    // inbound leg it produces.
    void manager
      .acceptTakeover(offer.callControlId, offer.callerNumber)
      .then((result) => {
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
      })
      .catch(() => {
        if (cancelled) return;
        setStatus('failed');
        setConnectError(CONNECT_FAILED_MESSAGE);
      });

    return () => {
      cancelled = true;
    };
  }, [manager, offer.callControlId, offer.callerNumber]);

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
      <View className="flex-1 items-center justify-center bg-[#fbfaff] p-6">
        <Text testID="active-call-error" className="text-center text-[15px] text-[#b42318]">
          {connectError}
        </Text>
        {onClose ? (
          <Pressable
            testID="active-call-error-close-button"
            accessibilityRole="button"
            onPress={onClose}
            className="mt-6 rounded-2xl px-4 py-2.5 active:bg-[#efedf4]"
          >
            <Text className="text-[15px] font-semibold text-[#5b6472]">{CLOSE_LABEL}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  if (activeCall === null && manager.lastEndReason !== null) {
    return (
      <View className="flex-1 items-center justify-center bg-[#fbfaff] p-6">
        <Text testID="active-call-ended" className="text-center text-[17px] font-semibold text-[#171525]">
          {manager.banner ?? CALL_ENDED_LABEL}
        </Text>
        {onClose ? (
          <Pressable
            testID="active-call-ended-close-button"
            accessibilityRole="button"
            onPress={onClose}
            className="mt-6 rounded-2xl px-4 py-2.5 active:bg-[#efedf4]"
          >
            <Text className="text-[15px] font-semibold text-[#5b6472]">{CLOSE_LABEL}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  // RF-22: never present an active call, or its controls, before the connection
  // is established.
  if (status === 'connecting' || !activeCall) {
    return (
      <View className="flex-1 items-center justify-center bg-[#fbfaff] p-6">
        <Text testID="active-call-connecting" className="text-2xl font-semibold text-[#171525]">
          {CONNECTING_LABEL}
        </Text>
      </View>
    );
  }

  return (
    <View
      className="flex-1 items-center bg-[#fbfaff] px-6"
      style={{ paddingTop: insets.top + 32 }}
    >
      <Text className="text-xl font-bold text-[#11181c]">{IN_CALL_LABEL}</Text>
      <Text testID="active-call-number" className="mt-4 text-[30px] font-semibold text-[#11181c]">
        {activeCall.callerNumber}
      </Text>
      <Text testID="active-call-duration" className="mt-2 text-lg text-[#5b6472]">
        {formatElapsed(elapsed)}
      </Text>

      {manager.banner ? (
        <Text testID="active-call-banner" className="mt-4 px-6 text-center text-sm text-[#b42318]">
          {manager.banner}
        </Text>
      ) : null}

      <View className="mt-12 flex-row gap-4">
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
          className="mt-10 rounded-2xl px-4 py-2.5 active:bg-[#efedf4]"
        >
          <Text className="text-[15px] font-semibold text-[#5b6472]">{CLOSE_LABEL}</Text>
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
      className={`rounded-full px-5 py-4 active:opacity-70 ${
        destructive ? 'bg-[#fee4e2]' : active ? 'bg-[#cfe0ff]' : 'bg-[#eef2f7]'
      }`}
    >
      <Text
        className={`text-[15px] font-semibold ${
          destructive ? 'text-[#b42318]' : 'text-[#11181c]'
        }`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
