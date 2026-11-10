import { ConfigService } from '@nestjs/config';

import {
  ANONYMOUS_ORIGIN,
  CallEventParserService,
} from './call-event-parser.service';

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      record_type: 'event',
      event_type: 'call.initiated',
      occurred_at: '2026-10-02T12:00:00.000Z',
      payload: {
        call_control_id: 'v3:abc123',
        from: '+51999999999',
        to: '+18005550100',
        start_time: '2026-10-02T12:00:00.000Z',
        ...overrides,
      },
    },
  };
}

function makeService(countryHint: string | undefined = 'PE'): CallEventParserService {
  const config = {
    get: jest.fn((key: string) =>
      key === 'DEFAULT_COUNTRY_CODE' ? countryHint : undefined,
    ),
  };
  return new CallEventParserService(config as unknown as ConfigService);
}

describe('CallEventParserService (Spec 004 RF-3, RF-4)', () => {
  let service: CallEventParserService;

  beforeEach(() => {
    service = makeService();
  });

  it('extracts the call control id, origin, destination, and timestamp (RF-3)', () => {
    const parsed = service.parse(envelope());

    expect(parsed.supported).toBe(true);
    expect(parsed.eventType).toBe('call.initiated');
    expect(parsed.callControlId).toBe('v3:abc123');
    expect(parsed.originNumber).toBe('+51999999999');
    expect(parsed.destinationNumber).toBe('+18005550100');
    expect(parsed.startedAt.toISOString()).toBe('2026-10-02T12:00:00.000Z');
  });

  it('normalizes a national origin using the configured country hint (RF-4)', () => {
    const parsed = service.parse(envelope({ from: '999999999' }));

    expect(parsed.originNumber).toBe('+51999999999');
  });

  it('normalizes a formatted origin to strict E.164 (RF-4)', () => {
    const parsed = service.parse(envelope({ from: '+51 999-999-999' }));

    expect(parsed.originNumber).toBe('+51999999999');
  });

  it.each(['', 'anonymous', 'UNKNOWN', 'Private', 'withheld'])(
    'maps a concealed caller id (%p) to ANONYMOUS (RF-4)',
    (raw) => {
      const parsed = service.parse(envelope({ from: raw }));

      expect(parsed.originNumber).toBe(ANONYMOUS_ORIGIN);
    },
  );

  it('maps a missing caller id to ANONYMOUS (RF-4)', () => {
    const parsed = service.parse({ data: { event_type: 'call.initiated', payload: { call_control_id: 'v3:x' } } });

    expect(parsed.originNumber).toBe(ANONYMOUS_ORIGIN);
  });

  it('falls back to ANONYMOUS when the origin cannot be normalized (RF-4)', () => {
    const parsed = service.parse(envelope({ from: 'not-a-number', to: '+18005550100' }));

    expect(parsed.originNumber).toBe(ANONYMOUS_ORIGIN);
  });

  it('normalizes the destination independently of the origin', () => {
    const parsed = service.parse(envelope({ to: '+1 (800) 555-0100' }));

    expect(parsed.destinationNumber).toBe('+18005550100');
  });

  it('normalizes the direction and treats a missing or unknown one as unknown (Spec 014)', () => {
    expect(service.parse(envelope({ direction: 'incoming' })).direction).toBe('incoming');
    expect(service.parse(envelope({ direction: 'outgoing' })).direction).toBe('outgoing');
    expect(service.parse(envelope({ direction: 'sideways' })).direction).toBe('unknown');
    expect(service.parse(envelope()).direction).toBe('unknown');
  });

  it('flags an unsupported event type and still parses what it can', () => {
    const raw = envelope();
    raw.data.event_type = 'call.bridged';

    const parsed = service.parse(raw);

    expect(parsed.supported).toBe(false);
    expect(parsed.callControlId).toBe('v3:abc123');
  });

  it('flags an event with no call control id as unsupported', () => {
    const raw = envelope();
    delete (raw.data.payload as Record<string, unknown>).call_control_id;

    const parsed = service.parse(raw);

    expect(parsed.supported).toBe(false);
    expect(parsed.callControlId).toBeNull();
  });

  it('never throws on a malformed payload', () => {
    expect(() => service.parse(undefined)).not.toThrow();
    expect(() => service.parse({})).not.toThrow();
    expect(() => service.parse('nonsense')).not.toThrow();

    const parsed = service.parse('nonsense');
    expect(parsed.supported).toBe(false);
    expect(parsed.originNumber).toBe(ANONYMOUS_ORIGIN);
  });

  it('falls back to the current instant when the timestamp is unusable (RF-3)', () => {
    const before = Date.now();

    const parsed = service.parse(envelope({ start_time: 'not-a-date' }));

    expect(parsed.startedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(parsed.startedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  /**
   * Verbatim payload shapes from Telnyx's published Call Control documentation,
   * so a change in the real contract breaks a test instead of silently making
   * ingestion a no-op. The signature guard already authenticates the sender, so
   * these assert *parsing*, not trust.
   */
  describe('documented Telnyx payload shapes', () => {
    it('parses the published call.initiated payload (RF-3, RF-4)', () => {
      // https://developers.telnyx.com/development/api-fundamentals/webhooks/receiving-webhooks
      const parsed = service.parse({
        data: {
          record_type: 'event',
          event_type: 'call.initiated',
          id: '0ccc7b54-4df3-4bca-a65a-3da1ecc777f0',
          occurred_at: '2018-02-02T22:25:27.521992Z',
          payload: {
            call_control_id: 'd14dbcee-880b-11eb-8204-02420a0f7568',
            connection_id: '7267xxxxxxxxxxxxxx',
            call_leg_id: 'd14dbcee-880b-11eb-8204-02420a0f7568',
            call_session_id: '428c31b6-abf3-3bc1-b7f4-5013ef9657c1',
            client_state: 'aGF2ZSBhIG5pY2UgZGF5ID1d',
            // Telnyx documents `from` with separators, not strict E.164.
            from: '+1-202-555-0133',
            to: '+12025550131',
            direction: 'incoming',
            state: 'parked',
          },
        },
        meta: { attempt: 1, delivered_to: 'http://example.com/webhooks' },
      });

      expect(parsed.supported).toBe(true);
      expect(parsed.callControlId).toBe('d14dbcee-880b-11eb-8204-02420a0f7568');
      // Separators are stripped; the PE country hint must not be applied to a
      // number that already carries a `+`, or a US caller would be mislabelled.
      expect(parsed.originNumber).toBe('+12025550133');
      expect(parsed.destinationNumber).toBe('+12025550131');
      expect(parsed.originNumber).not.toBe(ANONYMOUS_ORIGIN);
      expect(parsed.direction).toBe('incoming');
    });

    it('parses the published v2-prefixed and v3-prefixed call control ids', () => {
      const v2 = service.parse(
        envelope({
          call_control_id: 'v2:rcSQADuW8cD1Ud1O0YVbFROiQ0_whGi3aHtpnbi_d34Hh6ELKvLZ3Q',
        }),
      );
      const v3 = service.parse(
        envelope({ call_control_id: 'v3:ehsopsWMfki2clglbX0x4zeJoD1lV52zwLnw7rDJq_-kJoSnZcr0LQ' }),
      );

      expect(v2.callControlId).toBe(
        'v2:rcSQADuW8cD1Ud1O0YVbFROiQ0_whGi3aHtpnbi_d34Hh6ELKvLZ3Q',
      );
      expect(v3.callControlId).toBe(
        'v3:ehsopsWMfki2clglbX0x4zeJoD1lV52zwLnw7rDJq_-kJoSnZcr0LQ',
      );
    });

    it('parses the published call.answered and call.hangup event names', () => {
      // Confirmed against Telnyx's Call Control callback reference.
      const answeredEvent = service.parse({
        data: { event_type: 'call.answered', payload: { call_control_id: 'v3:a' } },
      });
      const hangupEvent = service.parse({
        data: { event_type: 'call.hangup', payload: { call_control_id: 'v3:a' } },
      });
      const speakEvent = service.parse({
        data: { event_type: 'call.speak.ended', payload: { call_control_id: 'v3:a' } },
      });

      expect(answeredEvent.supported).toBe(true);
      expect(hangupEvent.supported).toBe(true);
      // Spec 018: the assistant's prompt-ended event is now claimed.
      expect(speakEvent.supported).toBe(true);
    });

    it('parses call.transcription data (Spec 018)', () => {
      const parsed = service.parse({
        data: {
          event_type: 'call.transcription',
          payload: {
            call_control_id: 'v3:a',
            transcription_data: {
              transcript: 'hola, busco a ana',
              confidence: 0.92,
              is_final: true,
            },
          },
        },
      });

      expect(parsed.supported).toBe(true);
      expect(parsed.transcription).toEqual({
        text: 'hola, busco a ana',
        confidence: 0.92,
        isFinal: true,
      });
    });

    it('parses a deepfake verdict (Spec 006)', () => {
      const parsed = service.parse({
        data: {
          event_type: 'call.deepfake_detection.result',
          payload: {
            call_control_id: 'v3:a',
            result: 'fake',
            score: 0.87,
            consistency: 94.5,
          },
        },
      });

      expect(parsed.supported).toBe(true);
      expect(parsed.deepfake).toEqual({
        result: 'fake',
        score: 0.87,
        consistency: 94.5,
        errorMessage: null,
      });
    });

    it('parses a deepfake silence timeout with null score and consistency', () => {
      const parsed = service.parse({
        data: {
          event_type: 'call.deepfake_detection.result',
          payload: { call_control_id: 'v3:a', result: 'silence_timeout' },
        },
      });

      expect(parsed.deepfake).toEqual({
        result: 'silence_timeout',
        score: null,
        consistency: null,
        errorMessage: null,
      });
    });

    it('parses a detection error as a diagnostic, not a verdict (Spec 006 RF-7)', () => {
      const parsed = service.parse({
        data: {
          event_type: 'call.deepfake_detection.error',
          payload: { call_control_id: 'v3:a', error_message: 'detection_timeout' },
        },
      });

      expect(parsed.supported).toBe(true);
      expect(parsed.deepfake).toEqual({
        result: null,
        score: null,
        consistency: null,
        errorMessage: 'detection_timeout',
      });
    });

    it('prefers the public recording URL and ignores a private bucket URI', () => {
      const parsed = service.parse({
        data: {
          event_type: 'call.recording.saved',
          payload: {
            call_control_id: 'v3:a',
            recording_id: 'rec-1',
            recording_urls: { wav: 's3://private-bucket/rec-1' },
            public_recording_urls: { wav: 'https://media.telnyx.example/rec-1.wav' },
          },
        },
      });

      expect(parsed.recording).toEqual({
        recordingId: 'rec-1',
        recordingUrl: 'https://media.telnyx.example/rec-1.wav',
        durationSeconds: 0,
      });
    });

    it('tolerates a payload with no start_time by falling back to occurred_at (RF-3)', () => {
      const parsed = service.parse({
        data: {
          record_type: 'event',
          event_type: 'call.initiated',
          occurred_at: '2020-07-10T05:08:59.668179Z',
          payload: {
            call_control_id: 'v2:abc',
            from: '+14234567891',
            to: '+12624755500',
            direction: 'incoming',
            state: 'parked',
          },
        },
      });

      expect(parsed.supported).toBe(true);
      expect(parsed.startedAt.toISOString()).toBe('2020-07-10T05:08:59.668Z');
    });
  });

  /**
   * Spec 021 (diagnostic): the token is the only field that can distinguish an
   * interrupted utterance from the one that replaced it, so the parser has to
   * hand it over intact — and must not throw on a value that is not ours.
   */
  describe('client state (Spec 021)', () => {
    function token(state: Record<string, unknown>): string {
      return Buffer.from(JSON.stringify(state)).toString('base64');
    }

    it('decodes the token the carrier echoed for the command', () => {
      const parsed = service.parse(
        envelope({
          client_state: token({ k: 'inject', n: 7 }),
          status: 'completed',
        }),
      );

      expect(parsed.clientState).toEqual({ k: 'inject', n: 7 });
      expect(parsed.speakStatus).toBe('completed');
    });

    it('leaves both fields absent when the event carries neither', () => {
      const parsed = service.parse(envelope());

      expect(parsed.clientState).toBeUndefined();
      expect(parsed.speakStatus).toBeUndefined();
    });

    it('reports an undecodable value as null instead of throwing', () => {
      const parsed = service.parse(envelope({ client_state: 'not-base64-json' }));

      expect(parsed.clientState).toBeNull();
    });

    it('rejects a decoded value that is not an object', () => {
      const parsed = service.parse(
        envelope({ client_state: Buffer.from('"just-a-string"').toString('base64') }),
      );

      expect(parsed.clientState).toBeNull();
    });

    it('surfaces the event id, which separates a retry from a new event', () => {
      const parsed = service.parse({
        data: {
          record_type: 'event',
          id: 'evt-1',
          event_type: 'call.speak.ended',
          occurred_at: '2026-11-04T20:06:06.000Z',
          payload: { call_control_id: 'v3:abc' },
        },
      });

      expect(parsed.eventId).toBe('evt-1');
      // For a speak event `startedAt` is the event's own occurrence time, so two
      // deliveries that disagree here are two events rather than one retry.
      expect(parsed.startedAt.toISOString()).toBe('2026-11-04T20:06:06.000Z');
    });

    it('leaves the event id absent when the envelope has none', () => {
      expect(service.parse(envelope()).eventId).toBeUndefined();
    });
  });
});
