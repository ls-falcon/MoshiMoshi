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
    direction: 'incoming',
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
  let prefixFilter: { evaluate: jest.Mock; record: jest.Mock };
  let callControl: { rejectCall: jest.Mock; answerCall: jest.Mock };
  let comfortAudio: { playRingbackTone: jest.Mock; stopRingback: jest.Mock };
  let answerOffer: { handleCallerHangup: jest.Mock; beginScreening: jest.Mock };
  let deviceSipBridge: {
    notifyDeviceLegAnswered: jest.Mock;
    notifyDeviceLegHangup: jest.Mock;
    ownsDeviceLeg: jest.Mock;
    isDialInProgress: jest.Mock;
    wasRecentlyDialing: jest.Mock;
    endRingingDeviceLeg: jest.Mock;
  };
  let config: { get: jest.Mock };

  beforeEach(() => {
    parser = { parse: jest.fn() };
    inbound = {
      handleInitiatedCall: jest.fn().mockResolvedValue({ call: {}, duplicate: false }),
      handleAnsweredCall: jest.fn().mockResolvedValue(null),
      handleHangupCall: jest.fn().mockResolvedValue(null),
    };
    prefixFilter = {
      evaluate: jest.fn().mockResolvedValue({
        blocked: false,
        prefixId: null,
        countryCode: null,
        blockedNumber: null,
      }),
      record: jest.fn().mockResolvedValue(undefined),
    };
    comfortAudio = {
      playRingbackTone: jest.fn().mockResolvedValue(true),
      stopRingback: jest.fn().mockResolvedValue(true),
    };
    answerOffer = {
      handleCallerHangup: jest.fn().mockResolvedValue(false),
      beginScreening: jest.fn().mockResolvedValue(undefined),
    };
    // Spec 014: dialled device legs are claimed by the bridge before the generic
    // handlers run; an untouched map falls through.
    deviceSipBridge = {
      notifyDeviceLegAnswered: jest.fn().mockResolvedValue(false),
      notifyDeviceLegHangup: jest.fn().mockResolvedValue(false),
      ownsDeviceLeg: jest.fn().mockReturnValue(false),
      isDialInProgress: jest.fn().mockReturnValue(false),
      wasRecentlyDialing: jest.fn().mockReturnValue(false),
      endRingingDeviceLeg: jest.fn().mockResolvedValue(false),
    };
    callControl = {
      rejectCall: jest.fn().mockResolvedValue(true),
      answerCall: jest.fn().mockResolvedValue(true),
    };
    config = { get: jest.fn().mockReturnValue(undefined) };

    controller = new TelephonyWebhookController(
      parser as unknown as CallEventParserService,
      inbound as unknown as InboundCallService,
      // Spec 005: the controller also answers/streams on initiate and releases
      // the session on hangup. No-op so the Spec 004 assertions stay focused.
      {
        answerAndStream: jest.fn().mockResolvedValue(false),
        endSession: jest.fn().mockResolvedValue(undefined),
      } as never,
      prefixFilter as never,
      // Spec 015: no personal-list verdict, so the Spec 007 path is unchanged.
      {
        evaluate: jest.fn().mockResolvedValue({ verdict: null }),
        record: jest.fn().mockResolvedValue(undefined),
      } as never,
      // Spec 020: no exception window, so every call follows the normal path.
      { activeMode: jest.fn().mockResolvedValue(null) } as never,
      callControl as never,
      comfortAudio as never,
      answerOffer as never,
      {
        start: jest.fn().mockResolvedValue(undefined),
        handleSpeakEnded: jest.fn().mockResolvedValue(undefined),
        handleTranscription: jest.fn().mockResolvedValue(undefined),
        handleHangup: jest.fn().mockResolvedValue(undefined),
      } as never,
      {
        isActive: jest.fn().mockReturnValue(false),
        handleTranscription: jest.fn().mockResolvedValue(undefined),
        handleRecordingSaved: jest.fn().mockResolvedValue(undefined),
        handleHangup: jest.fn().mockResolvedValue(undefined),
      } as never,
      deviceSipBridge as never,
      // Spec 017: direct reception is fire-and-forget; the assertion belongs to its
      // own suite, not to the webhook wiring spec.
      { start: jest.fn().mockResolvedValue('bridged'), forget: jest.fn() } as never,
      config as never,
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

  // Spec 014: the device's own parked leg arrives here whenever the portal
  // forces a webhook URL onto the credential connection. Rejecting it would kill
  // the app's leg before the bridge can join it.
  it('acknowledges an outgoing leg without ingesting or rejecting it (Spec 014)', async () => {
    parser.parse.mockReturnValue(parsed({ direction: 'outgoing' }));

    const result = await controller.handleCallControl({});

    expect(result.statusCode).toBe(200);
    expect(result.data.outcome).toBe('ignored');
    expect(inbound.handleInitiatedCall).not.toHaveBeenCalled();
    expect(callControl.rejectCall).not.toHaveBeenCalled();
  });

  it('takes the normal path when the direction is absent', async () => {
    parser.parse.mockReturnValue(parsed({ direction: 'unknown' }));

    await controller.handleCallControl({});

    expect(inbound.handleInitiatedCall).toHaveBeenCalledTimes(1);
  });

  it('still answers 200 when ingestion throws, so Telnyx does not retry (RF-16)', async () => {
    parser.parse.mockReturnValue(parsed());
    inbound.handleInitiatedCall.mockRejectedValue(new Error('database down'));

    const result = await controller.handleCallControl({});

    expect(result.statusCode).toBe(200);
    expect(result.data.outcome).toBe('error');
  });

  // Spec 009 Task 4: the hold tone.
  it('starts the hold tone for a non-blocked inbound call (Spec 009 RF-1)', async () => {
    parser.parse.mockReturnValue(parsed());

    await controller.handleCallControl({});

    expect(comfortAudio.playRingbackTone).toHaveBeenCalledWith('v3:1');
  });

  it('never starts the hold tone for a blocked call (Spec 009 RF-1)', async () => {
    parser.parse.mockReturnValue(parsed());
    prefixFilter.evaluate.mockResolvedValue({ blocked: true });

    await controller.handleCallControl({});

    expect(comfortAudio.playRingbackTone).not.toHaveBeenCalled();
  });

  it('stops the hold tone and withdraws the offer on hangup (Spec 009 RF-7, RF-12, RF-28)', async () => {
    parser.parse.mockReturnValue(parsed({ eventType: 'call.hangup' }));

    await controller.handleCallControl({});

    expect(answerOffer.handleCallerHangup).toHaveBeenCalledWith('v3:1');
    expect(comfortAudio.stopRingback).toHaveBeenCalledWith('v3:1');
  });

  // Manual-testing switch: answer and offer with no media stream, so no VAD gate
  // is armed and silence cannot terminate the call.
  it('answers and offers immediately when the VAD bypass is enabled', async () => {
    parser.parse.mockReturnValue(parsed());
    inbound.handleInitiatedCall.mockResolvedValue({
      call: { user_id: 7, call_id: 3 },
      duplicate: false,
    });
    config.get.mockImplementation((key: string) =>
      key === 'SCREENING_BYPASS_VAD' ? 'true' : undefined,
    );

    const result = await controller.handleCallControl({});

    expect(result.data.outcome).toBe('processed');
    expect(callControl.answerCall).toHaveBeenCalledWith('v3:1');
    expect(comfortAudio.playRingbackTone).toHaveBeenCalledWith('v3:1');
    expect(answerOffer.beginScreening).toHaveBeenCalledWith({
      callControlId: 'v3:1',
      userId: 7,
      reason: 'analysis_window_elapsed',
      audioFrames: [],
    });
  });
});
