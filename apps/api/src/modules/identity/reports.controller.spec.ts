import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { ReportsController } from './reports.controller';
import type { ReportsService } from './reports.service';

const USER = 42;
const CALL_ID = 7;

function harness(result: Awaited<ReturnType<ReportsService['submit']>>) {
  const reports = { submit: jest.fn().mockResolvedValue(result) };
  const controller = new ReportsController(reports as unknown as ReportsService);
  const request = { user: { user_id: USER } } as never;
  return { controller, reports, request };
}

const DTO = { callId: CALL_ID, category: 'PHISHING_SCAM' as const };

describe('ReportsController (Spec 023)', () => {
  it('stores the report against the token subject and the call, never a body user id (RF-4, RF-18)', async () => {
    const { controller, reports, request } = harness({ ok: true, replaced: false });

    const response = await controller.submit(request, { ...DTO, comment: 'hola' });

    expect(response.data).toEqual({ replaced: false });
    expect(reports.submit).toHaveBeenCalledWith(USER, CALL_ID, 'PHISHING_SCAM', 'hola');
  });

  it('reports a replacement as such (RF-6, RF-17)', async () => {
    const { controller, request } = harness({ ok: true, replaced: true });

    const response = await controller.submit(request, DTO);

    expect(response.data).toEqual({ replaced: true });
  });

  it('refuses a concealed caller with 400 (RF-13)', async () => {
    const { controller, request } = harness({ ok: false, reason: 'anonymous' });

    await expect(controller.submit(request, DTO)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a whitelisted or own number with 409 (RF-14)', async () => {
    for (const reason of ['whitelisted', 'own_number'] as const) {
      const { controller, request } = harness({ ok: false, reason });

      await expect(controller.submit(request, DTO)).rejects.toBeInstanceOf(ConflictException);
    }
  });

  it('answers 404 for a call that no longer exists (RF-18 edge case)', async () => {
    const { controller, request } = harness({ ok: false, reason: 'unknown_call' });

    await expect(controller.submit(request, DTO)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a call that has not ended with 409 (RF-18)', async () => {
    const { controller, request } = harness({ ok: false, reason: 'call_not_ended' });

    await expect(controller.submit(request, DTO)).rejects.toBeInstanceOf(ConflictException);
  });
});
