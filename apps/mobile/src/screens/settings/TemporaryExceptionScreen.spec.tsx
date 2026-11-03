import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import type { SqliteExecutor } from '../../services/database/database';
import type { ExceptionMirrorPort } from '../../services/exception/exception-mirror';
import { TemporaryExceptionScreen } from './TemporaryExceptionScreen';

const TOKEN = 'access-token';

/** Minimal one-row store: the screen reads and writes `LOCAL_FILTER_EXCEPTION`. */
function fakeDb(initial: Record<string, unknown> | null = null) {
  let row = initial;

  const db: SqliteExecutor = {
    execAsync: async () => undefined,
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('DELETE')) {
        row = null;
        return;
      }
      if (sql.startsWith('INSERT')) {
        const [, , mode, before, silenceBefore, start, expiry, synced] = params as unknown[];
        row = {
          profile_status_effective: 'AVAILABLE',
          silence_filter_effective: 0,
          exception_mode: mode,
          profile_status_before: before,
          silence_filter_before: silenceBefore,
          exception_started_at: start,
          exception_expires_at: expiry,
          synced_at: synced,
        };
        return;
      }
      if (sql.startsWith('UPDATE') && row !== null) {
        row.synced_at = params[0];
      }
    },
    getAllAsync: async <T,>() => (row === null ? [] : [row as T]),
    withTransactionAsync: async (fn: () => Promise<void>) => {
      await fn();
    },
  };

  return { db, row: () => row };
}

function harness(options: { initial?: Record<string, unknown> | null; failMirror?: boolean } = {}) {
  const { db, row } = fakeDb(options.initial ?? null);
  const port: ExceptionMirrorPort = {
    activate: jest.fn(async () => {
      if (options.failMirror) {
        throw new Error('offline');
      }
      return { active: true, exception: null, cloudActive: true };
    }) as unknown as ExceptionMirrorPort['activate'],
    cancel: jest.fn(async () => ({
      active: false,
      exception: null,
      cloudActive: false,
    })) as unknown as ExceptionMirrorPort['cancel'],
  };

  const onBack = jest.fn();
  const onChanged = jest.fn();

  render(
    <TemporaryExceptionScreen
      db={db}
      accessToken={TOKEN}
      port={port}
      onBack={onBack}
      onChanged={onChanged}
    />,
  );

  return { port, row, onBack, onChanged };
}

function inFifteenMinutes() {
  return new Date(Date.now() + 15 * 60_000).toISOString();
}

describe('TemporaryExceptionScreen (Spec 020)', () => {
  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('offers both modes and the three durations (RF-1, RF-2, RF-17)', () => {
    harness();

    expect(screen.getByText('Timbrar directo')).toBeTruthy();
    expect(screen.getByText('Filtro básico')).toBeTruthy();
    expect(screen.getByText('15 min')).toBeTruthy();
    expect(screen.getByText('30 min')).toBeTruthy();
    expect(screen.getByText('60 min')).toBeTruthy();
  });

  it('activates the chosen mode and duration, writing locally and mirroring (RF-8)', async () => {
    const { port, row, onChanged } = harness();

    fireEvent.press(screen.getByTestId('exception-mode-basic'));
    fireEvent.press(screen.getByTestId('exception-duration-30'));
    fireEvent.press(screen.getByTestId('exception-activate'));

    await waitFor(() => expect(port.activate).toHaveBeenCalled());

    const [token, mode, minutes] = (port.activate as jest.Mock).mock.calls[0];
    expect(token).toBe(TOKEN);
    expect(mode).toBe('BASIC_SCREENING');
    expect(minutes).toBe(30);
    expect(row()?.exception_mode).toBe('BASIC_SCREENING');
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows the countdown and the active mode (RF-13)', async () => {
    harness({ initial: { exception_mode: 'DIRECT_RING', exception_started_at: new Date().toISOString(), exception_expires_at: inFifteenMinutes(), profile_status_before: 'AVAILABLE', silence_filter_before: 0, synced_at: new Date().toISOString() } });

    await waitFor(() => expect(screen.getByTestId('exception-active')).toBeTruthy());
    expect(screen.getByTestId('exception-remaining')).toHaveTextContent(/^Termina en 15 min$/);
    expect(screen.getByText('Timbrar directo')).toBeTruthy();
  });

  it('says when the cloud mirror is still pending (RF-15)', async () => {
    harness({ initial: { exception_mode: 'DIRECT_RING', exception_started_at: new Date().toISOString(), exception_expires_at: inFifteenMinutes(), profile_status_before: 'AVAILABLE', silence_filter_before: 0, synced_at: null } });

    await waitFor(() =>
      expect(screen.getByTestId('exception-cloud-pending')).toBeTruthy(),
    );
  });

  it('keeps the window and reports the gap when the mirror fails', async () => {
    const { row } = harness({ failMirror: true });

    fireEvent.press(screen.getByTestId('exception-activate'));

    await waitFor(() => expect(row()?.exception_mode).toBe('DIRECT_RING'));
    expect(screen.getByTestId('exception-cloud-pending')).toBeTruthy();
  });

  it('cancels, mirrors the cancellation and states that filtering is back (RF-11, RF-12)', async () => {
    const { port, row } = harness({
      initial: {
        exception_mode: 'DIRECT_RING',
        exception_started_at: new Date().toISOString(),
        exception_expires_at: inFifteenMinutes(),
        profile_status_before: 'AVAILABLE',
        silence_filter_before: 0,
        synced_at: new Date().toISOString(),
      },
    });

    await waitFor(() => expect(screen.getByTestId('exception-cancel')).toBeTruthy());
    fireEvent.press(screen.getByTestId('exception-cancel'));

    await waitFor(() => expect(port.cancel).toHaveBeenCalledWith(TOKEN));
    expect(row()).toBeNull();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Esperando llamada',
      expect.stringContaining('El filtrado normal está de vuelta'),
    );
  });

  it('expires on its own clock and notifies without the backend (RF-9, RF-10, RF-12)', async () => {
    const { row } = harness({
      initial: {
        exception_mode: 'DIRECT_RING',
        exception_started_at: new Date(Date.now() - 20 * 60_000).toISOString(),
        exception_expires_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        profile_status_before: 'AVAILABLE',
        silence_filter_before: 0,
        synced_at: new Date().toISOString(),
      },
    });

    // The window is expired on read, so the screen renders the activation form
    // and the expiry path runs on mount, clearing the dead row.
    await waitFor(() => expect(row()).toBeNull());
    expect(Alert.alert).toHaveBeenCalledWith(
      'Esperando llamada',
      expect.stringContaining('El filtrado normal está de vuelta'),
    );
  });
});
