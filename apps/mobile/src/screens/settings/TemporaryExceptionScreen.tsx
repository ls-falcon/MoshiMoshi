import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check } from 'lucide-react-native';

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

import { Text } from '../../components/AppText';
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
const ACTION_ERROR = 'No pudimos completar la acción. Inténtalo de nuevo.';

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
  const [error, setError] = useState<string | null>(null);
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
    setError(null);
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
    } catch {
      setError(ACTION_ERROR);
    } finally {
      setBusy(false);
    }
  }, [accessToken, db, duration, mode, onChanged, port]);

  const cancel = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelException(db, port, accessToken);
      setReadKey((current) => current + 1);
      Alert.alert(EXCEPTION_LABELS.title, exceptionEndNotice('cancelled'));
      onChanged?.();
    } catch {
      setError(ACTION_ERROR);
    } finally {
      setBusy(false);
    }
  }, [accessToken, db, onChanged, port]);

  return (
    <View className="flex-1 bg-canvas px-5" style={{ paddingTop: insets.top + 16 }}>
      {onBack ? (
        <Pressable
          testID="exception-back"
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={onBack}
          className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-icon active:bg-brand-soft"
        >
          <ArrowLeft size={22} color="#4a4654" strokeWidth={1.75} />
        </Pressable>
      ) : null}

      <Text className="text-[25px] font-semibold text-ink">{EXCEPTION_LABELS.title}</Text>
      <Text className="mt-2 text-sm text-secondary">{EXCEPTION_LABELS.description}</Text>

      {error ? (
        <Text testID="exception-error" className="mt-3 text-sm text-danger">
          {error}
        </Text>
      ) : null}

      {active && activeException !== null ? (
        <View
          testID="exception-active"
          className="mt-6 rounded-card border border-line bg-card p-4"
        >
          <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
            {EXCEPTION_LABELS.activeTitle}
          </Text>
          <Text testID="exception-remaining" className="mt-2 text-[26px] font-semibold text-ink">
            {formatRemaining(activeException, now)}
          </Text>
          <Text testID="exception-mode-active" className="mt-1 text-sm text-secondary">
            {activeException.mode === 'DIRECT_RING'
              ? EXCEPTION_LABELS.directRing
              : EXCEPTION_LABELS.basicScreening}
          </Text>
          {window?.syncedAt === null ? (
            <Text testID="exception-cloud-pending" className="mt-3 text-xs text-warning">
              {EXCEPTION_LABELS.cloudPendingNotice}
            </Text>
          ) : null}
          <Pressable
            testID="exception-cancel"
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void cancel()}
            className="mt-4 items-center rounded-button bg-danger-soft py-3 active:opacity-70"
          >
            <Text className="text-base font-semibold text-danger">{EXCEPTION_LABELS.cancel}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text className="mt-6 text-sm font-semibold text-ink">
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

          <Text className="mt-6 text-sm font-semibold text-ink">
            {EXCEPTION_LABELS.durationTitle}
          </Text>
          <View className="mt-2 flex-row gap-3">
            {EXCEPTION_DURATION_MINUTES.map((minutes) => {
              const selected = duration === minutes;
              return (
                <Pressable
                  key={minutes}
                  testID={`exception-duration-${minutes}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => setDuration(minutes)}
                  className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-card border py-3 ${
                    selected ? 'border-brand bg-card' : 'border-line bg-card'
                  }`}
                >
                  <Text className="text-base font-semibold text-ink">
                    {`${minutes} ${EXCEPTION_LABELS.minutesSuffix}`}
                  </Text>
                  {selected ? <Check size={16} color="#6452dd" strokeWidth={2.2} /> : null}
                </Pressable>
              );
            })}
          </View>

          <Pressable
            testID="exception-activate"
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void activate()}
            className="mt-8 items-center rounded-button bg-brand py-4 active:scale-[0.99]"
          >
            <Text className="text-[15px] font-semibold text-white">{EXCEPTION_LABELS.activate}</Text>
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
      className={`mt-2 rounded-card border p-4 ${
        selected ? 'border-brand bg-card' : 'border-line bg-card'
      }`}
    >
      <View className="flex-row items-center justify-between">
        <Text className="text-base font-semibold text-ink">{label}</Text>
        {selected ? <Check size={18} color="#6452dd" strokeWidth={2.2} /> : null}
      </View>
      <Text className="mt-1 text-xs text-muted">{hint}</Text>
    </Pressable>
  );
}
