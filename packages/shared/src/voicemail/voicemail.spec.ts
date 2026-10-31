import {
  VOICEMAIL_EXCERPT_MAX,
  VOICEMAIL_LABELS,
  VOICEMAIL_PUSH_TYPE,
  isUnread,
  isVoicemailPushPayload,
  transcriptExcerpt,
} from './voicemail';

describe('voicemail contract (Spec 019)', () => {
  it('builds a single-line excerpt and truncates', () => {
    expect(transcriptExcerpt('  hola \n  mundo  ')).toBe('hola mundo');
    const long = 'a'.repeat(VOICEMAIL_EXCERPT_MAX + 10);
    const excerpt = transcriptExcerpt(long);
    expect(excerpt.length).toBeLessThanOrEqual(VOICEMAIL_EXCERPT_MAX);
    expect(excerpt.endsWith('…')).toBe(true);
  });

  it('validates the push payload', () => {
    expect(
      isVoicemailPushPayload({
        type: VOICEMAIL_PUSH_TYPE,
        voicemailId: 1,
        callerNumber: '+51999999999',
        excerpt: 'hola',
      }),
    ).toBe(true);
    expect(isVoicemailPushPayload({ type: VOICEMAIL_PUSH_TYPE })).toBe(false);
  });

  it('exposes Spanish labels', () => {
    expect(VOICEMAIL_LABELS.title).toBe('Nuevo mensaje de voz');
    expect(VOICEMAIL_LABELS.play).toBe('Reproducir');
  });

  it('treats a message without a read timestamp as unread (Spec 022 RF-7)', () => {
    expect(isUnread({ readAt: null })).toBe(true);
    expect(isUnread({ readAt: '2026-10-31T10:00:00.000Z' })).toBe(false);
  });
});
