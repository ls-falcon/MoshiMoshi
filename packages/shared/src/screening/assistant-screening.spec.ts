import {
  ASSISTANT_NAME_GREETING,
  ASSISTANT_REASON_GREETING,
  NAME_MATCH_LABELS,
  SCREENING_TRANSCRIPT_TYPE,
  isScreeningUpdatePayload,
} from './assistant-screening';

describe('assistant screening contract (Spec 018)', () => {
  it('exports the Spanish greetings', () => {
    expect(ASSISTANT_NAME_GREETING).toContain('nombre y apellido');
    expect(ASSISTANT_REASON_GREETING).toContain('motivo');
  });

  it('maps every name-match result to a Spanish label', () => {
    expect(NAME_MATCH_LABELS.MATCH).toBe('Nombre verificado');
    expect(NAME_MATCH_LABELS.MISMATCH).toBe('Nombre no verificado');
    expect(NAME_MATCH_LABELS.UNKNOWN).toBe('Nombre no verificado');
  });

  it('validates a screening update payload', () => {
    expect(
      isScreeningUpdatePayload({
        type: SCREENING_TRANSCRIPT_TYPE,
        callControlId: 'v3:1',
        nameMatch: 'MATCH',
        fragments: [{ text: 'hola', sequence: 0 }],
      }),
    ).toBe(true);
    expect(isScreeningUpdatePayload({ type: SCREENING_TRANSCRIPT_TYPE })).toBe(false);
    expect(isScreeningUpdatePayload(null)).toBe(false);
  });
});
