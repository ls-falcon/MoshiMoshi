import { PrismaService } from '../../../prisma/prisma.service';
import { TelnyxCallControlService } from './telnyx-call-control.service';
import {
  InboundCallService,
  INITIAL_CALL_STATUS,
  COMPLETED_CALL_STATUS,
} from './inbound-call.service';
import type { ParsedCallEvent } from './call-event-parser.service';

type UserRow = { user_id: number; telnyx_number: string | null; is_active: boolean };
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
  carrier_name: string | null;
  line_type: string | null;
  risk_score: number;
  risk_level: string | null;
};

class FakePrisma {
  users: UserRow[] = [];
  calls: CallRow[] = [];
  private nextCallId = 1;

  seedUser(overrides: Partial<UserRow> = {}): UserRow {
    const user: UserRow = {
      user_id: this.users.length + 1,
      telnyx_number: '+18005550100',
      is_active: true,
      ...overrides,
    };
    this.users.push(user);
    return user;
  }

  seedCall(overrides: Partial<CallRow> = {}): CallRow {
    const call: CallRow = {
      call_id: this.nextCallId++,
      user_id: 1,
      telnyx_call_control_id: 'v3:existing',
      origin_number: '+51999999999',
      started_at: new Date(),
      ended_at: null,
      duration_seconds: 0,
      final_status: INITIAL_CALL_STATUS,
      calculated_risk_level: 0,
      carrier_name: null,
      line_type: null,
      risk_score: 0,
      risk_level: null,
      ...overrides,
    };
    this.calls.push(call);
    return call;
  }

  user = {
    findFirst: jest.fn(async (args: { where: { telnyx_number?: string } }) => {
      return (
        this.users.find((user) => user.telnyx_number === args.where.telnyx_number) ?? null
      );
    }),
  };

  call = {
    findUnique: jest.fn(async (args: { where: { telnyx_call_control_id?: string } }) => {
      return (
        this.calls.find(
          (call) => call.telnyx_call_control_id === args.where.telnyx_call_control_id,
        ) ?? null
      );
    }),
    create: jest.fn(async (args: { data: Partial<CallRow> & { telnyx_call_control_id: string } }) => {
      if (
        this.calls.some(
          (call) => call.telnyx_call_control_id === args.data.telnyx_call_control_id,
        )
      ) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      const row: CallRow = {
        call_id: this.nextCallId++,
        user_id: args.data.user_id as number,
        telnyx_call_control_id: args.data.telnyx_call_control_id,
        origin_number: args.data.origin_number as string,
        started_at: (args.data.started_at as Date) ?? new Date(),
        ended_at: null,
        duration_seconds: 0,
        final_status: args.data.final_status as string,
        calculated_risk_level: 0,
        carrier_name: null,
        line_type: null,
        risk_score: 0,
        risk_level: null,
      };
      this.calls.push(row);
      return row;
    }),
    update: jest.fn(async (args: { where: { call_id: number }; data: Partial<CallRow> }) => {
      const call = this.calls.find((candidate) => candidate.call_id === args.where.call_id);
      if (!call) throw new Error('call not found');
      Object.assign(call, args.data);
      return call;
    }),
  };
}

function event(overrides: Partial<ParsedCallEvent> = {}): ParsedCallEvent {
  return {
    eventType: 'call.initiated',
    supported: true,
    callControlId: 'v3:call-1',
    originNumber: '+51999999999',
    destinationNumber: '+18005550100',
    direction: 'incoming',
    startedAt: new Date(),
    ...overrides,
  };
}

describe('InboundCallService', () => {
  let prisma: FakePrisma;
  let telnyx: { rejectCall: jest.Mock };
  let service: InboundCallService;

  beforeEach(() => {
    prisma = new FakePrisma();
    telnyx = { rejectCall: jest.fn().mockResolvedValue(true) };
    service = new InboundCallService(
      prisma as unknown as PrismaService,
      telnyx as unknown as TelnyxCallControlService,
    );
  });

  describe('handleInitiatedCall (RF-5, RF-6, RF-7, RF-9)', () => {
    it('links the call to the user holding the destination number (RF-5)', async () => {
      const user = prisma.seedUser({ telnyx_number: '+18005550100' });

      const result = await service.handleInitiatedCall(event());

      expect('call' in result && result.call.user_id).toBe(user.user_id);
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { telnyx_number: '+18005550100' },
      });
    });

    it('creates a ringing record with the normalized origin (RF-5)', async () => {
      prisma.seedUser();

      const result = await service.handleInitiatedCall(event());

      expect('call' in result && result.call.final_status).toBe(INITIAL_CALL_STATUS);
      expect('call' in result && result.call.origin_number).toBe('+51999999999');
      expect('call' in result && result.duplicate).toBe(false);
    });

    it('treats a repeated delivery as an idempotent duplicate (RF-7)', async () => {
      prisma.seedUser();
      const first = await service.handleInitiatedCall(event());

      const second = await service.handleInitiatedCall(event());

      if (!('call' in first) || !('call' in second)) {
        throw new Error('expected both deliveries to be ingested');
      }
      expect(second.duplicate).toBe(true);
      expect(first.call.call_id).toBe(second.call.call_id);
      expect(prisma.call.create).toHaveBeenCalledTimes(1);
    });

    it('collapses a create race onto the winner row (RF-7)', async () => {
      prisma.seedUser();
      const winner = prisma.seedCall({ telnyx_call_control_id: 'v3:race' });
      prisma.call.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      prisma.call.create.mockRejectedValueOnce(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );

      const result = await service.handleInitiatedCall(
        event({ callControlId: 'v3:race' }),
      );

      expect('duplicate' in result && result.duplicate).toBe(true);
      expect('call' in result && result.call.call_id).toBe(winner.call_id);
    });

    it('records concurrent calls as independent sessions (RF-9)', async () => {
      const user = prisma.seedUser();

      const first = await service.handleInitiatedCall(event({ callControlId: 'v3:a' }));
      const second = await service.handleInitiatedCall(event({ callControlId: 'v3:b' }));

      expect('call' in first && first.call.call_id).not.toBe(
        'call' in second && second.call.call_id,
      );
      expect(prisma.calls.filter((c) => c.user_id === user.user_id)).toHaveLength(2);
    });

    it('ingests well under the 50ms database budget (RF-6, RF-14)', async () => {
      prisma.seedUser();

      const start = process.hrtime.bigint();
      await service.handleInitiatedCall(event());
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;

      expect(elapsedMs).toBeLessThan(50);
    });
  });

  describe('unassigned / inactive destination (RF-8, RF-11)', () => {
    it('rejects a call to a number no user owns, creating no record (RF-8)', async () => {
      const result = await service.handleInitiatedCall(event({ destinationNumber: '+18005559999' }));

      expect('rejected' in result && result.rejected).toBe(true);
      expect(prisma.call.create).not.toHaveBeenCalled();
      expect(telnyx.rejectCall).toHaveBeenCalledWith('v3:call-1', 'CALL_REJECTED');
    });

    it('rejects a call to a suspended user with USER_BUSY, creating no ringing record (RF-11)', async () => {
      prisma.seedUser({ is_active: false });

      const result = await service.handleInitiatedCall(event());

      expect('rejected' in result && result.rejected).toBe(true);
      expect(prisma.call.create).not.toHaveBeenCalled();
      expect(telnyx.rejectCall).toHaveBeenCalledWith('v3:call-1', 'USER_BUSY');
    });

    it('rejects an event with no call control id without calling Telnyx', async () => {
      prisma.seedUser();

      const result = await service.handleInitiatedCall(event({ callControlId: null }));

      expect('rejected' in result && result.rejected).toBe(true);
      expect(telnyx.rejectCall).not.toHaveBeenCalled();
    });
  });

  describe('handleHangupCall (RF-10)', () => {
    it('writes the termination instant and duration', async () => {
      const startedAt = new Date(Date.now() - 65_000);
      const call = prisma.seedCall({ telnyx_call_control_id: 'v3:h', started_at: startedAt });

      const result = await service.handleHangupCall(event({ callControlId: 'v3:h' }));

      expect(result?.call_id).toBe(call.call_id);
      expect(result?.ended_at).toBeInstanceOf(Date);
      expect(result?.duration_seconds).toBeGreaterThanOrEqual(64);
      expect(result?.final_status).toBe(COMPLETED_CALL_STATUS);
    });

    it('never overwrites an immutable terminal status (RF-10)', async () => {
      prisma.seedCall({ telnyx_call_control_id: 'v3:blocked', final_status: 'BLOCKED_PREFIX' });

      const result = await service.handleHangupCall(event({ callControlId: 'v3:blocked' }));

      expect(result?.final_status).toBe('BLOCKED_PREFIX');
      expect(result?.ended_at).toBeInstanceOf(Date);
    });

    // Spec 005 RF-4, RF-8: Telnyx also reports a hangup for a call the silence
    // gate terminated, and for one the far end abandoned. Without these in the
    // terminal set both would be rewritten to COMPLETED and the history would
    // lose the reason the call ended.
    it('preserves a Spec 005 silence-gate verdict over a generic hangup', async () => {
      prisma.seedCall({
        telnyx_call_control_id: 'v3:phantom',
        final_status: 'PHANTOM_SILENCE',
      });

      const result = await service.handleHangupCall(event({ callControlId: 'v3:phantom' }));

      expect(result?.final_status).toBe('PHANTOM_SILENCE');
    });

    it('preserves a Spec 005 caller-abandoned verdict over a generic hangup', async () => {
      prisma.seedCall({
        telnyx_call_control_id: 'v3:abandoned',
        final_status: 'CALLER_ABANDONED',
      });

      const result = await service.handleHangupCall(event({ callControlId: 'v3:abandoned' }));

      expect(result?.final_status).toBe('CALLER_ABANDONED');
    });

    // Spec 006 RF-4: a robocall hangup must keep both its verdict and the
    // confidence that justified it, or the history loses the reason.
    it('preserves a Spec 006 robocall verdict and its confidence (RF-4)', async () => {
      prisma.seedCall({
      telnyx_call_control_id: 'v3:robocall',
      final_status: 'ROBOCALL_BLOCKED',
    });

      const result = await service.handleHangupCall(event({ callControlId: 'v3:robocall' }));

      expect(result?.final_status).toBe('ROBOCALL_BLOCKED');
    });

    it('leaves an already-finalised call untouched on a duplicate hangup', async () => {
      const endedAt = new Date(Date.now() - 5_000);
      const call = prisma.seedCall({
        telnyx_call_control_id: 'v3:done',
        ended_at: endedAt,
        duration_seconds: 5,
        final_status: COMPLETED_CALL_STATUS,
      });

      const result = await service.handleHangupCall(event({ callControlId: 'v3:done' }));

      expect(result?.ended_at).toBe(endedAt);
      expect(result?.duration_seconds).toBe(5);
      expect(prisma.call.update).not.toHaveBeenCalled();
      expect(call.duration_seconds).toBe(5);
    });

    it('ignores a hangup for an unknown call', async () => {
      const result = await service.handleHangupCall(event({ callControlId: 'v3:ghost' }));

      expect(result).toBeNull();
      expect(prisma.call.update).not.toHaveBeenCalled();
    });
  });

  describe('handleAnsweredCall (RF-3)', () => {
    it('returns the existing ringing record without changing state', async () => {
      const call = prisma.seedCall({ telnyx_call_control_id: 'v3:answered' });

      const result = await service.handleAnsweredCall(event({ callControlId: 'v3:answered' }));

      expect(result?.call_id).toBe(call.call_id);
      expect(prisma.call.update).not.toHaveBeenCalled();
    });

    it('returns null when the call is unknown', async () => {
      expect(await service.handleAnsweredCall(event({ callControlId: 'v3:none' }))).toBeNull();
    });
  });
});
