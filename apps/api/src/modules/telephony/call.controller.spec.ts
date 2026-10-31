import type { CallHistoryItem } from '@moshimoshi/shared';

import { CallController } from './call.controller';
import { CallHistoryService } from './services/call-history.service';

const ITEM: CallHistoryItem = {
  callId: 1,
  originNumber: '+51999999999',
  startedAt: '2026-10-02T12:00:00.000Z',
  endedAt: '2026-10-02T12:01:05.000Z',
  durationSeconds: 65,
  status: 'COMPLETED',
  statusLabel: 'Llamada completada',
};

describe('CallController (Spec 004 RF-12, RF-15)', () => {
  it('scopes the query to the token subject, never a request parameter', async () => {
    const listForUser = jest.fn().mockResolvedValue([ITEM]);
    const controller = new CallController(
      { listForUser } as unknown as CallHistoryService,
      {} as never,
    );

    const result = await controller.list({ user: { user_id: 7 } });

    expect(listForUser).toHaveBeenCalledWith(7, { category: 'all', q: undefined });
    expect(result.statusCode).toBe(200);
    expect(result.data).toEqual([ITEM]);
  });

  it('ignores any caller-supplied user id because none is read', async () => {
    const listForUser = jest.fn().mockResolvedValue([]);
    const controller = new CallController(
      { listForUser } as unknown as CallHistoryService,
      {} as never,
    );

    // A cross-user probe would try to influence the scope through the request;
    // the controller has no such input, so only the token subject is used.
    await controller.list({ user: { user_id: 7 }, query: { userId: '99' } } as never);

    expect(listForUser).toHaveBeenCalledWith(7, { category: 'all', q: undefined });
    expect(listForUser).not.toHaveBeenCalledWith(99, expect.anything());
  });

  it('annotates each row with a Spanish status label (RF-17)', async () => {
    const listForUser = jest.fn().mockResolvedValue([ITEM]);
    const controller = new CallController(
      { listForUser } as unknown as CallHistoryService,
      {} as never,
    );

    const result = await controller.list({ user: { user_id: 1 } });

    expect(result.data[0].status).toBe('COMPLETED');
    expect(result.data[0].statusLabel).toBe('Llamada completada');
  });
});
