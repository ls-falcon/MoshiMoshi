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

/** The signed-in account's public profile, returned by `GET /users/me`. */
export type { UserProfile, UserProfileUpdate } from './user/profile';

export type { EphemeralTelephonyToken } from './telephony/token';

/** Spec 008 RF-1: the per-user realtime channel path, shared by both platforms. */
export { REALTIME_PATH } from './telephony/realtime';

export {
  CALL_HISTORY_CATEGORIES,
  CALL_STATUS_LABELS,
  callStatusLabel,
  formatCallDuration,
  matchesHistoryCategory,
  matchesHistoryQuery,
  normalizeSearchText,
} from './call/history';
export type { CallDetail, CallHistoryCategory, CallHistoryItem } from './call/history';

/** Spec 009: the answer-offer lifecycle shared by the API and the mobile client. */
export {
  ANSWER_ACTION_LABELS,
  ANSWER_OFFER_DEADLINE_MS,
} from './call/answer-offer';
export type {
  ActiveScreeningSnapshot,
  AnswerOffer,
  AnswerOfferState,
  AnswerAction,
} from './call/answer-offer';

/** Spec 015: the personal allow/block lists shared by the API and the device. */
export {
  MAX_PERSONAL_LIST_ENTRIES,
  PERSONAL_LIST_ERROR_MESSAGES,
  isPersonalListKind,
  parseListNumber,
} from './lists/personal-list';
export type {
  PersonalListEntry,
  PersonalListErrorCode,
  PersonalListKind,
  ParsedListNumber,
} from './lists/personal-list';

/** Spec 015 RF-24: the keyed, non-reversible membership hash. */
export {
  derivePersonalListKey,
  hashListedNumber,
} from './lists/hash';

/** Spec 017 RF-2: the wake-up push that precedes a direct-ring dial. */
export { DIRECT_RING_PUSH_TYPE, isDirectRingPushPayload } from './call/direct-ring';
export type { DirectRingPushPayload } from './call/direct-ring';

/** Spec 006: the carrier's synthetic-voice verdict. */
export {
  DEEPFAKE_HANGUP_CONSISTENCY,
  DEEPFAKE_HANGUP_SCORE,
  DEEPFAKE_LABELS,
  deepfakeLabel,
  isConfidentDeepfake,
  readDeepfakeVerdict,
} from './call/deepfake';
export type { DeepfakeResult, DeepfakeVerdict } from './call/deepfake';

/** Spec 021: quick replies and free text spoken through the assistant. */
export {
  QUICK_REPLIES,
  SPEECH_MAX_LENGTH,
  findQuickReply,
  sanitizeSpeechText,
} from './call/screening-speech';
export type { QuickReply } from './call/screening-speech';

/** Spec 023: collaborative post-call reporting. */
export {
  REPORT_CATEGORIES,
  REPORT_COMMENT_MAX,
  REPORT_FLOOR,
  REPORT_LABELS,
  REPORT_WINDOW_DAYS,
  dangerRank,
  isReportCategory,
  majorityCategory,
  reportLabel,
  sanitizeReportComment,
} from './reputation/report';
export type { ReportCategory } from './reputation/report';

/** Spec 022: the user's availability profile. */
export {
  AVAILABILITY_PROFILES,
  PROFILE_LABELS,
  isAvailabilityProfile,
  suppressesVoicemailPush,
} from './profile/availability-profile';
export type { AvailabilityProfile } from './profile/availability-profile';

/** Spec 020: the temporary "expecting a call" exception. */export {
  EXCEPTION_DURATION_MINUTES,
  EXCEPTION_LABELS,
  MINUTE_MS,
  exceptionEndNotice,
  exceptionExpiry,
  formatRemaining,
  isExceptionActive,
  isExceptionDuration,
  isExceptionMode,
  remainingMinutes,
} from './exception/temporary-exception';
export type {
  ExceptionDurationMinutes,
  ExceptionEndReason,
  ExceptionMode,
  TemporaryException,
  TemporaryExceptionStatus,
} from './exception/temporary-exception';

/** Spec 016: caller identity, line type and preventive risk level. */
export {
  CARRIER_LABELS,
  CONCEALED_CALLER_ID,
  RISK_BAND_LOW_MAX,
  RISK_BAND_MEDIUM_MAX,
  RISK_LEVEL_LABELS,
  clampRiskScore,
  riskLevelFor,
} from './identity/caller-identity';
export type { CallerIdentity, CallerLineType, RiskLevel } from './identity/caller-identity';

/** Spec 018: assistant screening, name verification and live transcription. */
export {
  ASSISTANT_NAME_GREETING,
  ASSISTANT_REASON_GREETING,
  NAME_MATCH_LABELS,
  SCREENING_TRANSCRIPT_TYPE,
  isScreeningUpdatePayload,
} from './screening/assistant-screening';
export type {
  NameMatchResult,
  ScreeningTranscriptFragment,
  ScreeningUpdatePayload,
} from './screening/assistant-screening';

/** Spec 019: smart voicemail and notification. */
export {
  VOICEMAIL_LABELS,
  VOICEMAIL_PUSH_TYPE,
  VOICEMAIL_EXCERPT_MAX,
  isUnread,
  isVoicemailPushPayload,
  transcriptExcerpt,
} from './voicemail/voicemail';
export type {
  VoicemailDownloadStatus,
  VoicemailPushPayload,
  VoicemailSummary,
} from './voicemail/voicemail';
