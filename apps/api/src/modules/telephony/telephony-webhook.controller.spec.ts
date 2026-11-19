import { CallEventParserService, type ParsedCallEvent } from './services/call-event-parser.service';
import { InboundCallService } from './services/inbound-call.service';
import { TelephonyWebhookController } from './telephony-webhook.controller';

/** The call control id every parsed event in this suite carries. */
const CALL_ID = 'v3:1';

function parsed(overrides: Partial<ParsedCallEvent> = {}): ParsedCallEvent {
  return {
    eventType: 'call.initiated',
    supported: true,
    callControlId: CALL_ID,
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
  let personalListFilter: { evaluate: jest.Mock; record: jest.Mock };
  let callControl: { rejectCall: jest.Mock; answerCall: jest.Mock };
  let comfortAudio: { playRingbackTone: jest.Mock; stopRingback: jest.Mock };
  let answerOffer: { handleCallerHangup: jest.Mock; beginScreening: jest.Mock };
  let assistantScreening: {
    start: jest.Mock;
    hasSession: jest.Mock;
    handleSpeakEnded: jest.Mock;
    handleTranscription: jest.Mock;
    handleHangup: jest.Mock;
  };
  let voicemail: {
    isActive: jest.Mock;
    handleTranscription: jest.Mock;
    handleLateTranscription: jest.Mock;
    handleRecordingSaved: jest.Mock;
    handleHangup: jest.Mock;
  };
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
    personalListFilter = {
      evaluate: jest.fn().mockResolvedValue({ verdict: null }),
      record: jest.fn().mockResolvedValue(undefined),
    };
    answerOffer = {
      handleCallerHangup: jest.fn().mockResolvedValue(false),
      beginScreening: jest.fn().mockResolvedValue(undefined),
    };
    assistantScreening = {
      start: jest.fn().mockResolvedValue(undefined),
      hasSession: jest.fn().mockReturnValue(false),
      handleSpeakEnded: jest.fn().mockResolvedValue(undefined),
      handleTranscription: jest.fn().mockResolvedValue(undefined),
      handleHangup: jest.fn().mockResolvedValue(undefined),
    };
    voicemail = {
      isActive: jest.fn().mockReturnValue(false),
      handleTranscription: jest.fn().mockResolvedValue(undefined),
      handleLateTranscription: jest.fn().mockResolvedValue(undefined),
      handleRecordingSaved: jest.fn().mockResolvedValue(undefined),
      handleHangup: jest.fn().mockResolvedValue(undefined),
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
    config = {
      get: jest.fn((key: string) =>
        key === 'TELNYX_DEEPFAKE_DETECTION' ? 'false' : undefined,
      ),
    };

    controller = new TelephonyWebhookController(
      parser as unknown as CallEventParserService,
      inbound as unknown as InboundCallService,
      prefixFilter as never,
      // Spec 015: no personal-list verdict, so the Spec 007 path is unchanged.
      personalListFilter as never,
      // Spec 020: no exception window, so every call follows the normal path.
      { activeMode: jest.fn().mockResolvedValue(null) } as never,
      // Spec 022: AVAILABLE, so the screening path is the one under test.
      { getProfile: jest.fn().mockResolvedValue('AVAILABLE') } as never,
      callControl as never,
      comfortAudio as never,
      answerOffer as never,
      assistantScreening as never,
      // Spec 006: verdict handling has its own suite.
      { handleResult: jest.fn(), handleError: jest.fn() } as never,
      // Spec 021: injected phrases are covered by their own suite.
      { handleSpeakEnded: jest.fn().mockResolvedValue(false) } as never,
      voicemail as never,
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

  it('routes active mailbox transcripts to the voicemail service', async () => {
    parser.parse.mockReturnValue(
      parsed({
        eventType: 'call.transcription',
        transcription: { text: 'dejo un mensaje', confidence: 1, isFinal: true },
      }),
    );
    voicemail.isActive.mockReturnValue(true);

    await controller.handleCallControl({});

    expect(voicemail.handleTranscription).toHaveBeenCalledWith(CALL_ID, 'dejo un mensaje');
    expect(assistantScreening.handleTranscription).not.toHaveBeenCalled();
  });

  it('routes late transcript fragments to the persisted voicemail after both sessions end', async () => {
    parser.parse.mockReturnValue(
      parsed({
        eventType: 'call.transcription',
        transcription: { text: 'gracias', confidence: 1, isFinal: true },
      }),
    );

    await controller.handleCallControl({});

    expect(voicemail.handleLateTranscription).toHaveBeenCalledWith(CALL_ID, 'gracias');
    expect(assistantScreening.handleTranscription).not.toHaveBeenCalled();
  });

  it('keeps active assistant transcripts out of the late-voicemail path', async () => {
    parser.parse.mockReturnValue(
      parsed({
        eventType: 'call.transcription',
        transcription: { text: 'soy ana', confidence: 1, isFinal: false },
      }),
    );
    assistantScreening.hasSession.mockReturnValue(true);

    await controller.handleCallControl({});

    expect(assistantScreening.handleTranscription).toHaveBeenCalledWith(CALL_ID, 'soy ana', false);
    expect(voicemail.handleLateTranscription).not.toHaveBeenCalled();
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

  // Specs 005/006 superseded the audio path: an unknown caller is answered and the
  // assistant speaks, so there is no ringback on this route any more (it remains for
  // direct ring, where the device is the one ringing).
  it('does not play a hold tone on the screening path (Spec 018)', async () => {
    parser.parse.mockReturnValue(parsed());

    await controller.handleCallControl({});

    expect(comfortAudio.playRingbackTone).not.toHaveBeenCalled();
    expect(assistantScreening.start).toHaveBeenCalledTimes(1);
  });

  it('never starts the hold tone for a blocked call (Spec 009 RF-1)', async () => {
    parser.parse.mockReturnValue(parsed());
    prefixFilter.evaluate.mockResolvedValue({ blocked: true });

    await controller.handleCallControl({});

    expect(comfortAudio.playRingbackTone).not.toHaveBeenCalled();
  });

  it('starts no assistant, offer or ringback for a prefix-blocked call (Spec 007 RF-12, RF-23)', async () => {
    parser.parse.mockReturnValue(parsed());
    prefixFilter.evaluate.mockResolvedValue({ blocked: true, prefixId: 1 });

    await controller.handleCallControl({});

    expect(callControl.rejectCall).toHaveBeenCalled();
    expect(assistantScreening.start).not.toHaveBeenCalled();
    expect(answerOffer.beginScreening).not.toHaveBeenCalled();
    expect(comfortAudio.playRingbackTone).not.toHaveBeenCalled();
  });

  it('refuses a blocked prefix as a called-party answer, not a routing failure', async () => {
    // SIP 403 makes a wholesale carrier re-route the call, which re-presents one
    // dial as several legs; 486 ends the hunt and is the tone the caller expects.
    parser.parse.mockReturnValue(parsed());
    prefixFilter.evaluate.mockResolvedValue({ blocked: true, prefixId: 1 });

    await controller.handleCallControl({});

    expect(callControl.rejectCall).toHaveBeenCalledWith(CALL_ID, 'USER_BUSY');
  });

  it('refuses a blacklisted number with the same cause (Spec 015 RF-15)', async () => {
    parser.parse.mockReturnValue(parsed());
    personalListFilter.evaluate.mockResolvedValue({ verdict: 'BLOCK' });

    await controller.handleCallControl({});

    expect(callControl.rejectCall).toHaveBeenCalledWith(CALL_ID, 'USER_BUSY');
  });

  it('stops the hold tone and withdraws the offer on hangup (Spec 009 RF-7, RF-12, RF-28)', async () => {
    parser.parse.mockReturnValue(parsed({ eventType: 'call.hangup' }));

    await controller.handleCallControl({});

    expect(answerOffer.handleCallerHangup).toHaveBeenCalledWith('v3:1');
    expect(comfortAudio.stopRingback).toHaveBeenCalledWith('v3:1');
  });

  // Spec 018: the assistant is the only screening path now that Specs 005/006
  // superseded the audio pipeline, so every unknown call answers and starts it.
  it('answers and starts the assistant for an unknown caller', async () => {
    parser.parse.mockReturnValue(parsed());
    inbound.handleInitiatedCall.mockResolvedValue({
      call: { user_id: 7, call_id: 3 },
      duplicate: false,
    });

    const result = await controller.handleCallControl({});

    expect(result.data.outcome).toBe('processed');
    expect(callControl.answerCall).toHaveBeenCalledWith('v3:1', { deepfakeDetection: false });
    expect(assistantScreening.start).toHaveBeenCalledWith('v3:1', 7, 3);
  });
});
