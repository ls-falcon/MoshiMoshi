import { ActiveCallService } from './active-call.service';

const CALL_ID = 'v3:active-1';

function harness(status = 'ANSWERED') {
  const rows = new Map<string, Record<string, unknown>>([
    [CALL_ID, { call_id: 1, telnyx_call_control_id: CALL_ID, final_status: status, started_at: new Date(), ended_at: null, duration_seconds: 0 }],
  ]);
  const updates: Array<{ where: unknown; data: Record<string, unknown> }> = [];

  const prisma = {
    call: {
      findUnique: jest.fn(async (args: { where: { telnyx_call_control_id: string } }) => {
        const row = rows.get(args.where.telnyx_call_control_id);
        return row ? { ...row } : null;
      }),
      update: jest.fn(async (args: { where: { call_id: number }; data: Record<string, unknown> }) => {
        updates.push({ where: args.where, data: args.data });
        const row = [...rows.values()].find((entry) => entry.call_id === args.where.call_id);
        if (row) Object.assign(row, args.data);
        return row;
      }),
    },
  };

  const service = new ActiveCallService(prisma as never);
  return { service, prisma, updates, rows };
}

describe('ActiveCallService (Spec 008 RF-12, RF-13, RF-14)', () => {
  describe('answering (RF-12)', () => {
    it('marks a call as answered once the user takes over', async () => {
      const { service, updates } = harness('RINGING');

      await service.markAnswered(CALL_ID);

      expect(updates).toHaveLength(1);
      expect(updates[0].data).toMatchObject({ final_status: 'ANSWERED' });
    });

    it('is idempotent for the same call', async () => {
      const { service, updates } = harness('RINGING');

      await service.markAnswered(CALL_ID);
      await service.markAnswered(CALL_ID);

      // The first call writes; the second is a no-op because the record is
      // already ANSWERED.
      expect(updates).toHaveLength(1);
    });

    it('is a no-op for a call already marked answered', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.markAnswered(CALL_ID);

      expect(updates).toHaveLength(0);
    });

    it('does not overwrite an already terminal verdict', async () => {
      const { service, updates } = harness('PHANTOM_SILENCE');

      await service.markAnswered(CALL_ID);

      expect(updates).toHaveLength(0);
    });

    it('ignores an unknown call', async () => {
      const { service, updates } = harness();

      await service.markAnswered('v3:missing');

      expect(updates).toHaveLength(0);
    });
  });

  describe('conclusion after takeover (RF-12)', () => {
    it('records USER_ANSWERED with a duration', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeUserHangup(CALL_ID, 42);

      expect(updates).toHaveLength(1);
      expect(updates[0].data).toMatchObject({
        final_status: 'USER_ANSWERED',
        duration_seconds: 42,
      });
      expect(updates[0].data.ended_at).toBeInstanceOf(Date);
    });

    it('never reports a negative duration', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeUserHangup(CALL_ID, -5);

      expect(updates[0].data.duration_seconds).toBe(0);
    });
  });

  describe('caller hangs up first (RF-13)', () => {
    it('records CALLER_HANGUP when the user had taken over', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeCallerHangup(CALL_ID, 12);

      expect(updates).toHaveLength(1);
      expect(updates[0].data).toMatchObject({
        final_status: 'CALLER_HANGUP',
        duration_seconds: 12,
      });
    });

    it('leaves a call the user never answered to the earlier stages', async () => {
      const { service, updates } = harness('RINGING');

      await service.finalizeCallerHangup(CALL_ID, 3);

      // Not a takeover call, so Spec 005/006 own the verdict. Overwriting it
      // here would erase why the call really ended.
      expect(updates).toHaveLength(0);
    });
  });

  describe('dispatch by reason (RF-12, RF-13, RF-14)', () => {
    it('routes a user hangup to USER_ANSWERED', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeCall(CALL_ID, 'user_hangup', 30);

      expect(updates[0].data.final_status).toBe('USER_ANSWERED');
    });

    it('routes a caller hangup to CALLER_HANGUP', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeCall(CALL_ID, 'caller_hangup', 8);

      expect(updates[0].data.final_status).toBe('CALLER_HANGUP');
    });

    it('routes a network drop to CALLER_HANGUP, since the leg is gone (RF-14)', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeCall(CALL_ID, 'network_drop', 20);

      expect(updates[0].data.final_status).toBe('CALLER_HANGUP');
    });

    it('never throws for an unknown call', async () => {
      const { service } = harness();

      await expect(
        service.finalizeCall('v3:missing', 'user_hangup', 1),
      ).resolves.toBeUndefined();
    });

    it('does not write twice for simultaneous hangups (edge case)', async () => {
      const { service, updates } = harness('ANSWERED');

      await service.finalizeCall(CALL_ID, 'user_hangup', 10);
      await service.finalizeCall(CALL_ID, 'caller_hangup', 10);

      // Atomic from the caller's point of view: the second leg to arrive is a
      // duplicate and must not overwrite the first verdict.
      expect(updates).toHaveLength(1);
    });
  });

  describe('privacy (RF-13)', () => {
    it('retains no audio for a concluded call', async () => {
      const { service } = harness('ANSWERED');

      await service.finalizeCall(CALL_ID, 'user_hangup', 5);

      expect(service.retainedBytes).toBe(0);
    });
  });
});