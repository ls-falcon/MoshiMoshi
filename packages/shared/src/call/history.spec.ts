import {
  CALL_HISTORY_CATEGORIES,
  matchesHistoryCategory,
  matchesHistoryQuery,
  normalizeSearchText,
} from './history';

describe('call history filters and search (Spec 004 RF-18 to RF-24)', () => {
  it('offers the five chips (RF-19)', () => {
    expect([...CALL_HISTORY_CATEGORIES]).toEqual([
      'all',
      'blocked',
      'answered',
      'transcribed',
      'voicemail',
    ]);
  });

  it('groups a call by its status and transcript (RF-20)', () => {
    expect(matchesHistoryCategory({ status: 'BLOCKED_PREFIX', hasTranscript: false }, 'blocked')).toBe(
      true,
    );
    expect(
      matchesHistoryCategory({ status: 'BLOCKED_BLACKLIST', hasTranscript: false }, 'blocked'),
    ).toBe(true);
    expect(
      matchesHistoryCategory({ status: 'ROBOCALL_BLOCKED', hasTranscript: false }, 'blocked'),
    ).toBe(true);
    expect(matchesHistoryCategory({ status: 'ANSWERED', hasTranscript: true }, 'answered')).toBe(
      true,
    );
    expect(matchesHistoryCategory({ status: 'ANSWERED', hasTranscript: true }, 'transcribed')).toBe(
      true,
    );
    expect(
      matchesHistoryCategory({ status: 'FORWARDED_VOICEMAIL', hasTranscript: true }, 'voicemail'),
    ).toBe(true);
    expect(matchesHistoryCategory({ status: 'ANSWERED', hasTranscript: false }, 'transcribed')).toBe(
      false,
    );
    expect(matchesHistoryCategory({ status: 'MISSED', hasTranscript: false }, 'all')).toBe(true);
  });

  it('ignores case and accents (RF-21)', () => {
    expect(normalizeSearchText('  Banco  ')).toBe('banco');
    expect(normalizeSearchText('Bancó')).toBe('banco');
    expect(normalizeSearchText('PÉREZ')).toBe('perez');
  });

  it('matches the number or the reason, and an empty query matches all (RF-21, RF-22)', () => {
    const item = { originNumber: '+51987654321', screeningTranscript: 'Llamo por el banco' };

    expect(matchesHistoryQuery(item, '987')).toBe(true);
    expect(matchesHistoryQuery(item, 'BANCO')).toBe(true);
    expect(matchesHistoryQuery(item, 'bancó')).toBe(true);
    expect(matchesHistoryQuery(item, 'colegio')).toBe(false);
    expect(matchesHistoryQuery(item, '')).toBe(true);
  });
});
