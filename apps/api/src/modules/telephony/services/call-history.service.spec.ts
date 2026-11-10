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
      hasTranscript: false,
      blockedRange: null,
    });
  });

  it('never shows a call ending before it started', () => {
    // A rejection is stamped "ended" with the server clock while `started_at` is
    // the carrier's, so the two disagree by milliseconds on a blocked call.
    const item = toCallHistoryItem(
      callRow({
        final_status: 'BLOCKED_PREFIX',
        started_at: new Date('2026-11-06T20:16:21.347Z'),
        ended_at: new Date('2026-11-06T20:16:21.311Z'),
        duration_seconds: 0,
      }) as never,
    );

    expect(item.endedAt).toBe('2026-11-06T20:16:21.347Z');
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
    const prisma = {
      call: { findMany },
      blockedPrefix: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CallHistoryService(prisma as unknown as PrismaService);

    await service.listForUser(42);

    expect(findMany).toHaveBeenCalledWith({
      where: { user_id: 42 },
      orderBy: { started_at: 'desc' },
      include: { screening: { select: { full_transcript: true } } },
    });
  });

  it('returns an empty list for a user with no calls', async () => {
    const prisma = {
      call: { findMany: jest.fn().mockResolvedValue([]) },
      blockedPrefix: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CallHistoryService(prisma as unknown as PrismaService);

    expect(await service.listForUser(1)).toEqual([]);
  });
});

describe('CallHistoryService filters, search and detail (Spec 004 RF-19 to RF-23)', () => {
  function row(
    callId: number,
    status: string,
    options: {
      transcript?: string | null;
      prefixId?: number | null;
      identity?: {
        carrier: string | null;
        lineType: string | null;
        score: number;
        level: string | null;
      };
    } = {},
  ) {
    return {
      call_id: callId,
      user_id: 42,
      origin_number: `+5198765432${callId}`,
      started_at: new Date(`2026-10-0${callId}T12:00:00.000Z`),
      ended_at: null,
      duration_seconds: 10,
      final_status: status,
      blocked_prefix_id: options.prefixId ?? null,
      carrier_name: options.identity?.carrier ?? null,
      line_type: options.identity?.lineType ?? null,
      risk_score: options.identity?.score ?? 0,
      risk_level: options.identity?.level ?? null,
      screening: options.transcript ? { full_transcript: options.transcript } : null,
      voicemail: options.transcript ? { transcript_text: options.transcript } : null,
    };
  }

  function harness(calls: ReturnType<typeof row>[]) {
    const prisma = {
      call: {
        findMany: jest.fn().mockResolvedValue(calls),
        findFirst: jest.fn(async (args: { where: { call_id: number; user_id: number } }) =>
          calls.find(
            (call) => call.call_id === args.where.call_id && call.user_id === args.where.user_id,
          ) ?? null,
        ),
      },
      blockedPrefix: {
        findMany: jest.fn().mockResolvedValue([
          { prefix_id: 5, country_code: 'PE', prefix: '14' },
        ]),
      },
    };
    return { service: new CallHistoryService(prisma as unknown as PrismaService), prisma };
  }

  it('keeps the list reverse-chronological in every filter (RF-18, RF-22)', async () => {
    const { service } = harness([
      row(3, 'ANSWERED'),
      row(2, 'BLOCKED_PREFIX', { prefixId: 5 }),
      row(1, 'FORWARDED_VOICEMAIL', { transcript: 'deja tu mensaje' }),
    ]);

    const all = await service.listForUser(42);

    expect(all.map((item) => item.callId)).toEqual([3, 2, 1]);
  });

  it('narrows to each group (RF-20)', async () => {
    const { service } = harness([
      row(3, 'ANSWERED', { transcript: 'hola' }),
      row(2, 'BLOCKED_PREFIX', { prefixId: 5 }),
      row(1, 'FORWARDED_VOICEMAIL', { transcript: 'mensaje' }),
    ]);

    expect((await service.listForUser(42, { category: 'blocked' })).map((i) => i.callId)).toEqual([2]);
    expect((await service.listForUser(42, { category: 'answered' })).map((i) => i.callId)).toEqual([3]);
    expect((await service.listForUser(42, { category: 'transcribed' })).map((i) => i.callId)).toEqual([
      3, 1,
    ]);
    expect((await service.listForUser(42, { category: 'voicemail' })).map((i) => i.callId)).toEqual([
      1,
    ]);
  });

  it('searches the number and the reason together, ignoring accents (RF-21)', async () => {
    const { service } = harness([
      row(2, 'ANSWERED', { transcript: 'Llamo por el banco' }),
      row(1, 'ANSWERED', { transcript: 'Es por el colegio' }),
    ]);

    expect((await service.listForUser(42, { q: 'banco' })).map((i) => i.callId)).toEqual([2]);
    expect((await service.listForUser(42, { q: '98765432' })).map((i) => i.callId)).toEqual([2, 1]);
    expect(await service.listForUser(42, { q: 'colegio' })).toHaveLength(1);
  });

  it('combines the active filter and the query with AND (RF-22)', async () => {
    const { service } = harness([
      row(3, 'ANSWERED', { transcript: 'Llamo por el banco' }),
      row(2, 'BLOCKED_PREFIX', { prefixId: 5, transcript: 'Es del banco' }),
      row(1, 'BLOCKED_PREFIX', { prefixId: 5, transcript: 'Es del colegio' }),
    ]);

    const result = await service.listForUser(42, { category: 'blocked', q: 'banco' });

    // Blocked AND matching the transcript, still newest first.
    expect(result.map((item) => item.callId)).toEqual([2]);
  });

  it('composes the blocked range for a rejected call (Spec 007 RF-22)', async () => {
    const { service } = harness([row(1, 'BLOCKED_PREFIX', { prefixId: 5 })]);

    const [item] = await service.listForUser(42);

    expect(item.blockedRange).toBe('+5114');
  });

  it('returns the detail with both transcripts and refuses another account (RF-23)', async () => {
    const { service } = harness([row(1, 'FORWARDED_VOICEMAIL', { transcript: 'deja tu mensaje' })]);

    const detail = await service.detailForUser(42, 1);
    expect(detail).toMatchObject({
      callId: 1,
      screeningTranscript: 'deja tu mensaje',
      voicemailTranscript: 'deja tu mensaje',
    });

    await expect(service.detailForUser(99, 1)).resolves.toBeNull();
  });

  it('includes the identity persisted at screening time (Spec 016 RF-13)', async () => {
    const { service } = harness([
      row(1, 'ANSWERED', {
        identity: { carrier: 'Claro', lineType: 'MOBILE', score: 55, level: 'MEDIUM' },
      }),
    ]);

    const detail = await service.detailForUser(42, 1);

    expect(detail).toMatchObject({
      carrier: 'Claro',
      lineType: 'MOBILE',
      riskScore: 55,
      riskLevel: 'MEDIUM',
    });
  });
});
