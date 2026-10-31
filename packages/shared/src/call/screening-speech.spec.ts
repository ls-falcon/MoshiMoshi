import {
  QUICK_REPLIES,
  SPEECH_MAX_LENGTH,
  findQuickReply,
  sanitizeSpeechText,
} from './screening-speech';

describe('screening speech contract (Spec 021)', () => {
  it('exposes the two quick replies with their consequence (RF-2, RF-8)', () => {
    expect(QUICK_REPLIES).toHaveLength(2);
    expect(findQuickReply('call_later')).toMatchObject({ terminal: true });
    expect(findQuickReply('who_is_calling')).toMatchObject({ terminal: false });
    expect(findQuickReply('unknown')).toBeNull();
    expect(findQuickReply(undefined)).toBeNull();
  });

  it('sanitizes free text and keeps a 100-character ceiling (RF-11, RF-12)', () => {
    expect(SPEECH_MAX_LENGTH).toBe(100);
    expect(sanitizeSpeechText('  hola \n  mundo  ')).toBe('hola mundo');
    expect(sanitizeSpeechText('a\u0000b')).toBe('a b');
    expect(sanitizeSpeechText('   ')).toBe('');
  });
});
