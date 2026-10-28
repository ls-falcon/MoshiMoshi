import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  EXCEPTION_DURATION_MINUTES,
  EXCEPTION_LABELS,
  exceptionEndNotice,
  formatRemaining,
  remainingMinutes,
} from '@moshimoshi/shared';
import type {
  ExceptionDurationMinutes,
  ExceptionMode,
  TemporaryException,
} from '@moshimoshi/shared';

import {
  activateException,
  cancelException,
} from '../../services/exception/exception-mirror';
import type { ExceptionMirrorPort, LocalWindow } from '../../services/exception/exception-mirror';
import { readStoredException } from '../../services/exception/local-exception';
import type { LocalExceptionRow } from '../../services/exception/local-exception';
import type { SqliteExecutor } from '../../services/database/database';

/**
 * Spec 020 RF-1, RF-2, RF-13, RF-17: activation, countdown and cancel.
 *
 * The screen owns the countdown because the device owns the timer: it re-renders
 * from the stored expiry and the wall clock, so backgrounding the app for ten
 * minutes does not freeze the displayed time at where it stopped, and no network
 * is needed to know how long is left.
 *
 * Expiry is detected here too. When the remaining time reaches zero the local
 * window is cleared and the user is told normal filtering is back (RF-12); the
 * backend mirror expires on its own timestamp, so a device that is asleep cannot
 * leave the cloud relaxing.
 */

const TICK_MS = 15_000;

export interface TemporaryExceptionScreenProps {
  db: SqliteExecutor;
  accessToken: string;
  port: ExceptionMirrorPort;
  onBack?: () => void;
  /** Lets the parent re-check the mirror when the screen closes. */
  onChanged?: () => void;
}

export function TemporaryExceptionScreen({
  db,
  accessToken,
  port,
  onBack,
  onChanged,
}: TemporaryExceptionScreenProps) {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<ExceptionMode>('DIRECT_RING');
  const [duration, setDuration] = useState<ExceptionDurationMinutes>(15);
  const [window, setWindow] = useState<LocalExceptionRow | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  /** Bumped after every local write so the row is re-read from the device. */
  const [readKey, setReadKey] = useState(0);

  useEffect(() => {
    let active = true;

    readStoredException(db)
      .then((row) => {
        if (active) {
          setWindow(row);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [db, readKey]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const activeException: TemporaryException | null = useMemo(
    () =>
      window === null
        ? null
        : { mode: window.mode, startedAt: window.startedAt, expiresAt: window.expiresAt },
    [window],
  );

  const remaining = remainingMinutes(activeException, now);
  const active = activeException !== null && remaining > 0;

  // RF-10, RF-12: the device clock ends the window even with no network.
  useEffect(() => {
    if (activeException === null || remaining > 0) {
      return;
    }
    void (async () => {
      await cancelException(db, port, accessToken);
      setReadKey((current) => current + 1);
      Alert.alert(EXCEPTION_LABELS.title, exceptionEndNotice('expired'));
      onChanged?.();
    })();
  }, [accessToken, activeException, db, onChanged, port, remaining]);

  const activate = useCallback(async () => {
    setBusy(true);
    try {
      const started: LocalWindow = await activateException(
        db,
        port,
        accessToken,
        mode,
        duration,
      );
      setWindow({
        mode: started.mode,
        startedAt: started.startedAt,
        expiresAt: started.expiresAt,
        profileStatusBefore: 'AVAILABLE',
        silenceFilterBefore: false,
        syncedAt: started.cloudActive ? started.startedAt : null,
      });
      setNow(new Date());
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }, [accessToken, db, duration, mode, onChanged, port]);

  const cancel = useCallback(async () => {
    setBusy(true);
    try {
      await cancelException(db, port, accessToken);
      setReadKey((current) => current + 1);
      Alert.alert(EXCEPTION_LABELS.title, exceptionEndNotice('cancelled'));
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }, [accessToken, db, onChanged, port]);

  return (
    <View className="flex-1 bg-[#f8f7fb] px-5" style={{ paddingTop: insets.top + 16 }}>
      {onBack ? (
        <Pressable
          testID="exception-back"
          accessibilityRole="button"
          onPress={onBack}
          className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
        >
          <Text className="text-xl text-[#373242]">←</Text>
        </Pressable>
      ) : null}

      <Text className="text-[25px] font-semibold text-[#171525]">{EXCEPTION_LABELS.title}</Text>
      <Text className="mt-2 text-sm text-[#777382]">{EXCEPTION_LABELS.description}</Text>

      {active && activeException !== null ? (
        <View testID="exception-active" className="mt-6 rounded-2xl border border-[#e9e6ee] bg-white p-4">
          <Text className="text-[11px] font-semibold tracking-[0.15em] text-[#777286]">
            {EXCEPTION_LABELS.activeTitle.toUpperCase()}
          </Text>
          <Text testID="exception-remaining" className="mt-2 text-[26px] font-semibold text-[#171525]">
            {formatRemaining(activeException, now)}
          </Text>
          <Text testID="exception-mode-active" className="mt-1 text-sm text-[#5b6472]">
            {activeException.mode === 'DIRECT_RING'
              ? EXCEPTION_LABELS.directRing
              : EXCEPTION_LABELS.basicScreening}
          </Text>
          {window?.syncedAt === null ? (
            <Text testID="exception-cloud-pending" className="mt-3 text-xs text-[#b54708]">
              {EXCEPTION_LABELS.cloudPendingNotice}
            </Text>
          ) : null}
          <Pressable
            testID="exception-cancel"
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void cancel()}
            className="mt-4 items-center rounded-2xl bg-[#fee4e2] py-3 active:opacity-70"
          >
            <Text className="text-base font-semibold text-[#b42318]">{EXCEPTION_LABELS.cancel}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text className="mt-6 text-sm font-semibold text-[#171525]">
            {EXCEPTION_LABELS.modeTitle}
          </Text>
          <ModeOption
            testID="exception-mode-direct"
            label={EXCEPTION_LABELS.directRing}
            hint={EXCEPTION_LABELS.directRingHint}
            selected={mode === 'DIRECT_RING'}
            onPress={() => setMode('DIRECT_RING')}
          />
          <ModeOption
            testID="exception-mode-basic"
            label={EXCEPTION_LABELS.basicScreening}
            hint={EXCEPTION_LABELS.basicScreeningHint}
            selected={mode === 'BASIC_SCREENING'}
            onPress={() => setMode('BASIC_SCREENING')}
          />

          <Text className="mt-6 text-sm font-semibold text-[#171525]">
            {EXCEPTION_LABELS.durationTitle}
          </Text>
          <View className="mt-2 flex-row gap-3">
            {EXCEPTION_DURATION_MINUTES.map((minutes) => (
              <Pressable
                key={minutes}
                testID={`exception-duration-${minutes}`}
                accessibilityRole="button"
                onPress={() => setDuration(minutes)}
                className={`flex-1 items-center rounded-2xl border py-3 ${
                  duration === minutes
                    ? 'border-brand bg-white'
                    : 'border-[#e9e6ee] bg-white/60'
                }`}
              >
                <Text className="text-base font-semibold text-[#171525]">
                  {`${minutes} ${EXCEPTION_LABELS.minutesSuffix}`}
                </Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            testID="exception-activate"
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void activate()}
            className="mt-8 items-center rounded-full bg-brand py-4 active:scale-[0.99]"
          >
            <Text className="text-base font-bold text-white">{EXCEPTION_LABELS.activate}</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

function ModeOption({
  testID,
  label,
  hint,
  selected,
  onPress,
}: {
  testID: string;
  label: string;
  hint: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className={`mt-2 rounded-2xl border p-4 ${
        selected ? 'border-brand bg-white' : 'border-[#e9e6ee] bg-white/60'
      }`}
    >
      <Text className="text-base font-semibold text-[#11181c]">{label}</Text>
      <Text className="mt-1 text-xs text-[#777382]">{hint}</Text>
    </Pressable>
  );
}
