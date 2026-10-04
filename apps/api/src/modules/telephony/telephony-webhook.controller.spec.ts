import { CallEventParserService, type ParsedCallEvent } from './services/call-event-parser.service';
import { InboundCallService } from './services/inbound-call.service';
import { TelephonyWebhookController } from './telephony-webhook.controller';

function parsed(overrides: Partial<ParsedCallEvent> = {}): ParsedCallEvent {
  return {
    eventType: 'call.initiated',
    supported: true,
    callControlId: 'v3:1',
    originNumber: '+51999999999',
    destinationNumber: '+18005550100',
    startedAt: new Date(),
    ...overrides,
  };
}

describe('TelephonyWebhookController (Spec 004 RF-3, RF-6, RF-7, RF-14)', () => {
  let parser: { parse: jest.Mock };
  let inbound: {
    handleInitiatedCall: jest.Mock;
    handleAnsweredCall: jest.Mock;
    handleHangupCall: jest.Mock;
  };
  let controller: TelephonyWebhookController;

  beforeEach(() => {
    parser = { parse: jest.fn() };
    inbound = {
      handleInitiatedCall: jest.fn().mockResolvedValue({ call: {}, duplicate: false }),
      handleAnsweredCall: jest.fn().mockResolvedValue(null),
      handleHangupCall: jest.fn().mockResolvedValue(null),
    };
    controller = new TelephonyWebhookController(
      parser as unknown as CallEventParserService,
      inbound as unknown as InboundCallService,
      // Spec 005: the controller also answers/streams on initiate and releases
      // the session on hangup. No-op so the Spec 004 assertions stay focused.
      {
        answerAndStream: jest.fn().mockResolvedValue(false),
        endSession: jest.fn().mockResolvedValue(undefined),
      } as never,
      // Spec 007: no prefix rules in this suite, so every call is allowed
      // through and the Spec 004 assertions are unaffected.
      {
        evaluate: jest.fn().mockResolvedValue({
          blocked: false,
          prefixId: null,
          countryCode: null,
          blockedNumber: null,
        }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      { rejectCall: jest.fn().mockResolvedValue(true) } as never,
    );
  });

  it('routes call.initiated to ingestion and acknowledges with 200 (RF-5)', async () => {
    parser.parse.mockReturnValue(parsed());

    const result = await controller.handleCallControl({});

    expect(inbound.handleInitiatedCall).toHaveBeenCalledTimes(1);
    expect(result.statusCode).toBe(200);
    expect(result.data.outcome).toBe('processed');
  });

  it('routes call.answered to its handler', async () => {
    parser.parse.mockReturnValue(parsed({ eventType: 'call.answered' }));

    await controller.handleCallControl({});

    expect(inbound.handleAnsweredCall).toHaveBeenCalledTimes(1);
    expect(inbound.handleInitiatedCall).not.toHaveBeenCalled();
  });

  it('routes call.hangup to its handler (RF-10)', async () => {
    parser.parse.mockReturnValue(parsed({ eventType: 'call.hangup' }));

    await controller.handleCallControl({});

    expect(inbound.handleHangupCall).toHaveBeenCalledTimes(1);
  });

  it('acknowledges an unsupported event without touching ingestion', async () => {
    parser.parse.mockReturnValue(parsed({ supported: false }));

    const result = await controller.handleCallControl({});

    expect(result.statusCode).toBe(200);
    expect(result.data.outcome).toBe('ignored');
    expect(inbound.handleInitiatedCall).not.toHaveBeenCalled();
  });

  it('acknowledges an event with no call control id', async () => {
    parser.parse.mockReturnValue(parsed({ callControlId: null }));

    const result = await controller.handleCallControl({});

    expect(result.data.outcome).toBe('ignored');
  });

  it('still answers 200 when ingestion throws, so Telnyx does not retry (RF-16)', async () => {
    parser.parse.mockReturnValue(parsed());
    inbound.handleInitiatedCall.mockRejectedValue(new Error('database down'));

    const result = await controller.handleCallControl({});

    expect(result.statusCode).toBe(200);
    expect(result.data.outcome).toBe('error');
  });
});
