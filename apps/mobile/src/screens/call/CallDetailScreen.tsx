import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
import {
  CARRIER_LABELS,
  CONCEALED_CALLER_ID,
  REPORT_CATEGORIES,
  REPORT_COMMENT_MAX,
  REPORT_LABELS,
  RISK_LEVEL_LABELS,
  sanitizeReportComment,
} from '@moshimoshi/shared';
import type {
  CallDetail,
  CallerLineType,
  ReportCategory,
  RiskLevel,
} from '@moshimoshi/shared';

import { extractApiErrorMessage } from '../../api/auth';
import { fetchCallDetail } from '../../api/calls';
import { submitReport } from '../../api/reports';
import { Text } from '../../components/AppText';
import { TextInput } from '../../components/AppTextInput';
import { isLocallyWhitelisted } from '../../services/lists/personal-list-store';
import { statusBadgeColor } from './CallHistoryScreen';
import { callDurationLabel, formatAbsoluteCallTime } from './formatCallTime';

/**
 * Spec 004 RF-23: everything the history list had to leave out of a row.
 *
 * The screen answers "what actually happened on this call": the exact instant,
 * the range that rejected it (Spec 007 RF-22), and the transcripts recorded by
 * the assistant or the mailbox. It is also the only place a call can be
 * rated (Spec 023 RF-1), because a report is only meaningful once the call has
 * ended (RF-18).
 */

export interface CallDetailScreenProps {
  accessToken: string;
  callId: number;
  onBack: () => void;
  /**
   * Spec 023 RF-1: whether this number is on the device's allow list, which hides
   * the rating. Injected so a spec never touches the native database; the default
   * reads the local SQLite copy, because that list never leaves the phone.
   */
  isWhitelisted?: (phoneNumber: string) => Promise<boolean> | boolean;
}

const DETAIL_FALLBACK = 'No pudimos cargar el detalle de la llamada.';
const REPORT_FALLBACK = 'No pudimos registrar el reporte.';
const CONCEALED_LABEL = 'Número oculto';
const REPORT_TITLE = 'Reportar número';
const REPORT_HINT = 'Ayuda a otros a saber qué era esta llamada.';
const COMMENT_PLACEHOLDER = 'Comentario (opcional)';
const SUBMIT_LABEL = 'Enviar reporte';
const SUBMITTING_LABEL = 'Enviando…';
const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.12em] text-muted';

const RISK_COLORS: Readonly<Record<RiskLevel, string>> = Object.freeze({
  LOW: '#1a7f37',
  MEDIUM: '#b54708',
  HIGH: '#b42318',
});

/** RF-17: the two accepted outcomes read differently on purpose. */
export const REPORT_FEEDBACK = Object.freeze({
  stored: 'Reporte registrado.',
  replaced: 'Reporte actualizado: reemplazamos tu reporte anterior.',
});

export function CallDetailScreen({
  accessToken,
  callId,
  onBack,
  isWhitelisted = isLocallyWhitelisted,
}: CallDetailScreenProps) {
  const insets = useSafeAreaInsets();
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [whitelisted, setWhitelisted] = useState(false);
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  useEffect(() => {
    let active = true;

    fetchCallDetail(accessToken, callId)
      .then((result) => {
        if (!active) return;
        setDetail(result);
        setError(null);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setError(extractApiErrorMessage(failure, DETAIL_FALLBACK));
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [accessToken, callId, reloadKey]);

  const originNumber = detail?.originNumber ?? '';
  const concealed = originNumber === CONCEALED_CALLER_ID;
  const hasDetail = detail !== null;

  /**
   * RF-1: the rating is offered only for a number the user has not already
   * declared safe. A whitelist read that fails is treated as "not listed". The
   * backend refuses a whitelisted number anyway, and hiding the action here would
   * be the wrong failure direction.
   */
  useEffect(() => {
    if (!hasDetail || concealed) {
      return undefined;
    }

    let active = true;
    void Promise.resolve(isWhitelisted(originNumber))
      .then((listed) => {
        if (active) setWhitelisted(listed);
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [hasDetail, concealed, originNumber, isWhitelisted]);

  const canReport = detail !== null && !concealed && !whitelisted;

  const retry = () => {
    setLoading(true);
    setError(null);
    setReloadKey((current) => current + 1);
  };

  const handleSubmit = async () => {
    if (detail === null || category === null || submitting) {
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const result = await submitReport(accessToken, {
        callId,
        category,
        comment: sanitizeReportComment(comment),
      });
      setFeedback({
        tone: 'success',
        message: result.replaced ? REPORT_FEEDBACK.replaced : REPORT_FEEDBACK.stored,
      });
    } catch (failure) {
      setFeedback({
        tone: 'error',
        message: extractApiErrorMessage(failure, REPORT_FALLBACK),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const renderReportForm = () => {
    if (!canReport) {
      return null;
    }

    return (
      <View testID="call-detail-report" className="mt-4 rounded-card border border-line bg-card p-4">
        <Text className="text-base font-semibold text-ink">{REPORT_TITLE}</Text>
        <Text className="mt-1 text-[13px] leading-5 text-secondary">{REPORT_HINT}</Text>

        <View className="mt-3 flex-row flex-wrap gap-2">
          {REPORT_CATEGORIES.map((key) => {
            const selected = key === category;
            return (
              <Pressable
                key={key}
                testID={`call-detail-report-category-${key}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => setCategory(key)}
                className={`min-h-[36px] justify-center rounded-full border px-3.5 ${
                  selected
                    ? 'border-brand bg-brand'
                    : 'border-line-strong bg-card active:bg-surface'
                }`}
              >
                <Text
                  className={`text-[13px] font-semibold ${
                    selected ? 'text-white' : 'text-body'
                  }`}
                >
                  {REPORT_LABELS[key]}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <TextInput
          testID="call-detail-report-comment"
          accessibilityLabel={COMMENT_PLACEHOLDER}
          value={comment}
          onChangeText={setComment}
          placeholder={COMMENT_PLACEHOLDER}
          placeholderTextColor="#6f6a7a"
          multiline
          maxLength={REPORT_COMMENT_MAX}
          className="mt-3 min-h-[80px] rounded-input border border-line-strong bg-surface px-4 py-3 text-[15px] text-ink"
        />

        <Pressable
          testID="call-detail-report-submit"
          accessibilityRole="button"
          accessibilityState={{ disabled: category === null || submitting }}
          disabled={category === null || submitting}
          onPress={() => void handleSubmit()}
          className={`mt-3 min-h-[48px] items-center justify-center rounded-button active:scale-[0.985] ${
            category === null || submitting ? 'bg-brand-soft' : 'bg-brand'
          }`}
        >
          <Text
            className={`text-[15px] font-semibold ${
              category === null || submitting ? 'text-body' : 'text-white'
            }`}
          >
            {submitting ? SUBMITTING_LABEL : SUBMIT_LABEL}
          </Text>
        </Pressable>

        {feedback ? (
          <Text
            testID="call-detail-report-feedback"
            className={`mt-3 text-[13px] font-medium ${
              feedback.tone === 'success' ? 'text-success' : 'text-danger'
            }`}
          >
            {feedback.message}
          </Text>
        ) : null}
      </View>
    );
  };

  const renderBody = () => {
    if (loading) {
      return (
        <View className="flex-1 items-center justify-center p-6">
          <ActivityIndicator color="#6452dd" testID="call-detail-loading" />
        </View>
      );
    }

    if (error !== null || detail === null) {
      return (
        <View className="flex-1 items-center justify-center p-6">
          <Text testID="call-detail-error" className="text-center text-[15px] text-danger">
            {error ?? DETAIL_FALLBACK}
          </Text>
          <Pressable
            testID="call-detail-retry-button"
            accessibilityRole="button"
            onPress={retry}
            className="mt-5 min-h-[44px] justify-center rounded-button bg-brand px-7 active:scale-[0.985]"
          >
            <Text className="text-[15px] font-semibold text-white">Reintentar</Text>
          </Pressable>
        </View>
      );
    }

    return (
      <ScrollView
        testID="call-detail-content"
        className="px-5"
        contentContainerStyle={{ paddingBottom: 32 }}
      >
        <View className="mt-2 rounded-card border border-line bg-card p-4">
          <View className="flex-row items-center justify-between">
            <Text
              testID="call-detail-number"
              className="flex-1 pr-2 text-[22px] font-semibold tracking-[-0.02em] text-ink"
            >
              {concealed ? CONCEALED_LABEL : detail.originNumber}
            </Text>
            <Text
              testID="call-detail-badge"
              className="overflow-hidden rounded-full px-2.5 py-1 text-xs font-semibold text-white"
              style={{ backgroundColor: statusBadgeColor(detail.status) }}
            >
              {detail.statusLabel}
            </Text>
          </View>

          <Text testID="call-detail-started" className="mt-3 text-sm text-secondary">
            {`Inicio: ${formatAbsoluteCallTime(detail.startedAt)}`}
          </Text>
          <Text testID="call-detail-duration" className="mt-1 text-sm text-secondary">
            {`Duración: ${callDurationLabel(detail)}`}
          </Text>

          {/* Spec 007 RF-22: the same sentence the row shows, spelled out here. */}
          {detail.blockedRange ? (
            <Text
              testID="call-detail-blocked-range"
              className="mt-2 text-sm font-medium text-danger"
            >
              {`Bloqueado por prefijo ${detail.blockedRange}`}
            </Text>
          ) : null}
        </View>

        {/* Spec 016 RF-13: the identity recorded at screening time. */}
        {detail.riskLevel ? (
          <View
            testID="call-detail-identity"
            className="mt-4 rounded-card border border-line bg-card p-4"
          >
            <Text className={SECTION_LABEL}>Identidad del número</Text>
            <Text testID="call-detail-carrier" className="mt-2 text-sm text-ink">
              {`Operador: ${detail.carrier ?? 'Desconocido'}`}
            </Text>
            <Text testID="call-detail-line-type" className="mt-1 text-sm text-ink">
              {`Línea: ${
                CARRIER_LABELS[detail.lineType as CallerLineType] ?? CARRIER_LABELS.UNKNOWN
              }`}
            </Text>
            <Text
              testID="call-detail-risk"
              className="mt-1 text-sm font-semibold"
              style={{ color: RISK_COLORS[detail.riskLevel as RiskLevel] ?? '#475467' }}
            >
              {`Riesgo: ${
                RISK_LEVEL_LABELS[detail.riskLevel as RiskLevel] ?? detail.riskLevel
              } (${detail.riskScore ?? 0})`}
            </Text>
          </View>
        ) : null}

        {detail.screeningTranscript ? (
          <View className="mt-4 rounded-card border border-line bg-card p-4">
            <Text className={SECTION_LABEL}>Transcripción de la detección</Text>
            <Text
              testID="call-detail-screening-transcript"
              className="mt-2 text-sm leading-6 text-ink"
            >
              {detail.screeningTranscript}
            </Text>
          </View>
        ) : null}

        {detail.voicemailTranscript ? (
          <View className="mt-4 rounded-card border border-line bg-card p-4">
            <Text className={SECTION_LABEL}>Transcripción del buzón</Text>
            <Text
              testID="call-detail-voicemail-transcript"
              className="mt-2 text-sm leading-6 text-ink"
            >
              {detail.voicemailTranscript}
            </Text>
          </View>
        ) : null}

        {renderReportForm()}
      </ScrollView>
    );
  };

  return (
    <View className="flex-1 bg-canvas" style={{ paddingTop: insets.top + 16 }}>
      <View className="px-5 pb-2">
        <Pressable
          testID="call-detail-back"
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={onBack}
          className="-ml-2 mb-2 h-10 w-10 items-center justify-center rounded-icon active:bg-brand-soft"
        >
          <ArrowLeft size={22} color="#4a4654" strokeWidth={1.75} />
        </Pressable>
        <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">MOSHIMOSHI</Text>
        <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-ink">
          Detalle de la llamada
        </Text>
      </View>
      {renderBody()}
    </View>
  );
}
