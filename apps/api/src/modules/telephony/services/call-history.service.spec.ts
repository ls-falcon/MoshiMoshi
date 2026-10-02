import { PrismaService } from '../../../prisma/prisma.service';
import { CallHistoryService, toCallHistoryItem } from './call-history.service';

type CallRow = {
  call_id: number;
  user_id: number;
  telnyx_call_control_id: string;
  origin_number: string;
  started_at: Date;
  ended_at: Date | null;
  duration_seconds: number;
  final_status: string;
  calculated_risk_level: number;
};

function callRow(overrides: Partial<CallRow> = {}): CallRow {
  return {
    call_id: 1,
    user_id: 1,
    telnyx_call_control_id: 'v3:1',
    origin_number: '+51999999999',
    started_at: new Date('2026-10-02T12:00:00.000Z'),
    ended_at: new Date('2026-10-02T12:01:05.000Z'),
    duration_seconds: 65,
    final_status: 'COMPLETED',
    calculated_risk_level: 0,
    ...overrides,
  };
}

describe('toCallHistoryItem (Spec 004 RF-12, RF-17)', () => {
  it('projects the internal row and attaches a Spanish label', () => {
    const item = toCallHistoryItem(callRow() as never);

    expect(item).toEqual({
      callId: 1,
      originNumber: '+51999999999',
      startedAt: '2026-10-02T12:00:00.000Z',
      endedAt: '2026-10-02T12:01:05.000Z',
      durationSeconds: 65,
      status: 'COMPLETED',
      statusLabel: 'Llamada completada',
    });
  });

  it('localizes a terminal filter status without changing the English value', () => {
    const item = toCallHistoryItem(callRow({ final_status: 'BLOCKED_PREFIX' }) as never);

    expect(item.status).toBe('BLOCKED_PREFIX');
    expect(item.statusLabel).toBe('Prefijo bloqueado');
  });

  it('keeps an anonymous origin readable and a live call without an end (RF-4)', () => {
    const item = toCallHistoryItem(
      callRow({ origin_number: 'ANONYMOUS', ended_at: null, final_status: 'RINGING' }) as never,
    );

    expect(item.originNumber).toBe('ANONYMOUS');
    expect(item.endedAt).toBeNull();
    expect(item.statusLabel).toBe('Timbrando');
  });

  it('falls back to a neutral label for an unknown status', () => {
    expect(toCallHistoryItem(callRow({ final_status: 'SOMETHING_NEW' }) as never).statusLabel).toBe(
      'Desconocido',
    );
  });
});

describe('CallHistoryService (Spec 004 RF-15)', () => {
  it('queries only the given user, newest first', async () => {
    const findMany = jest.fn().mockResolvedValue([callRow()]);
    const prisma = { call: { findMany } };
    const service = new CallHistoryService(prisma as unknown as PrismaService);

    await service.listForUser(42);

    expect(findMany).toHaveBeenCalledWith({
      where: { user_id: 42 },
      orderBy: { started_at: 'desc' },
    });
  });

  it('returns an empty list for a user with no calls', async () => {
    const prisma = { call: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new CallHistoryService(prisma as unknown as PrismaService);

    expect(await service.listForUser(1)).toEqual([]);
  });
});
