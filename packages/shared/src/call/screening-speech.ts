/**
 * Spec 021: what the user can make the assistant say during screening.
 *
 * Two kinds of phrase. **Informational** ones ask the caller something and the
 * screening continues afterwards; **terminal** ones close the conversation and the
 * call goes to the mailbox. The distinction is data, not UI logic, so the API and
 * the app cannot disagree about what "Llame más tarde" does.
 */

export interface QuickReply {
  id: string;
  text: string;
  terminal: boolean;
}

export const QUICK_REPLIES: readonly QuickReply[] = Object.freeze([
  { id: 'call_later', text: 'Llame más tarde, por favor.', terminal: true },
  { id: 'who_is_calling', text: '¿De parte de quién, por favor?', terminal: false },
]);

/** RF-12: free text is a quick intervention, not a message. */
export const SPEECH_MAX_LENGTH = 100;

/** True when `id` is one of the catalogue's quick replies. */
export function findQuickReply(id: unknown): QuickReply | null {
  if (typeof id !== 'string') {
    return null;
  }
  return QUICK_REPLIES.find((reply) => reply.id === id) ?? null;
}

/**
 * RF-11: trim, collapse whitespace and drop control characters.
 *
 * The result is what gets spoken; a string that is only punctuation or emoji comes
 * back empty and is refused by the caller.
 */
export function sanitizeSpeechText(value: string): string {
  const withoutControls = value.replace(
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    /[\u0000-\u001f\u007f]/g,
    ' ',
  );
  return withoutControls.replace(/\s+/g, ' ').trim();
}
