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

export {
  CALL_STATUS_LABELS,
  callStatusLabel,
  formatCallDuration,
} from './call/history';
export type { CallHistoryItem } from './call/history';
