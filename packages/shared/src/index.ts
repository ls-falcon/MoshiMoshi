export {
  normalizePhoneNumber,
  isValidE164,
  COUNTRY_CALLING_CODES,
  SUPPORTED_COUNTRY_CODES,
} from './phone/normalize';

/** Spec 007: country-scoped prefix blocklist evaluation, shared by both platforms. */
export {
  PREFIX_DIGITS_PATTERN,
  validatePrefixInput,
  composeBlockedNumber,
  resolveCountryFromNumber,
  matchBlockedPrefix,
  isPrefixBlocked,
  resolvePrefixSubsumption,
} from './phone/prefix-matcher';
export type {
  ValidatedPrefix,
  PrefixSubsumptionAction,
  PrefixSubsumptionResult,
  StoredPrefix,
  PrefixMatch,
} from './phone/prefix-matcher';

export type { ApiResponse } from './api/response';

export type { EphemeralTelephonyToken } from './telephony/token';

/** Spec 008 RF-1: the per-user realtime channel path, shared by both platforms. */
export { REALTIME_PATH } from './telephony/realtime';

export {
  CALL_STATUS_LABELS,
  callStatusLabel,
  formatCallDuration,
} from './call/history';
export type { CallHistoryItem } from './call/history';

/** Spec 009: the answer-offer lifecycle shared by the API and the mobile client. */
export {
  ANSWER_ACTION_LABELS,
  ANSWER_OFFER_DEADLINE_MS,
} from './call/answer-offer';
export type {
  AnswerOffer,
  AnswerOfferState,
  AnswerAction,
} from './call/answer-offer';
