import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { CallDetail } from '@moshimoshi/shared';

import { fetchCallDetail } from '../../api/calls';
import { submitReport } from '../../api/reports';
import { CallDetailScreen } from './CallDetailScreen';

jest.mock('../../api/calls', () => ({ fetchCallDetail: jest.fn() }));
jest.mock('../../api/reports', () => ({ submitReport: jest.fn() }));

const fetchCallDetailMock = fetchCallDetail as jest.MockedFunction<typeof fetchCallDetail>;
const submitReportMock = submitReport as jest.MockedFunction<typeof submitReport>;

const ACCESS_TOKEN = 'access-token';
const CALL_ID = 7;

function detail(overrides: Partial<CallDetail> = {}): CallDetail {
  return {
    callId: CALL_ID,
    originNumber: '+51999999999',
    startedAt: '2026-09-28T08:05:00.000Z',
    endedAt: '2026-09-28T08:06:05.000Z',
    durationSeconds: 65,
    status: 'COMPLETED',
    statusLabel: 'Llamada completada',
    hasTranscript: false,
    blockedRange: null,
    screeningTranscript: null,
    voicemailTranscript: null,
    carrier: 'Claro',
    lineType: 'MOBILE',
    riskScore: 55,
    riskLevel: 'MEDIUM',
    ...overrides,
  };
}

function renderScreen(options: {
  isWhitelisted?: jest.Mock;
  onBack?: jest.Mock;
} = {}) {
  const isWhitelisted = options.isWhitelisted ?? jest.fn(async () => false);
  const onBack = options.onBack ?? jest.fn();

  render(
    <CallDetailScreen
      accessToken={ACCESS_TOKEN}
      callId={CALL_ID}
      onBack={onBack}
      isWhitelisted={isWhitelisted}
    />,
  );

  return { isWhitelisted, onBack };
}

describe('CallDetailScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchCallDetailMock.mockResolvedValue(detail());
  });

  it('loads one call by id with the bearer token (RF-23)', async () => {
    renderScreen();

    await waitFor(() => expect(fetchCallDetailMock).toHaveBeenCalledWith(ACCESS_TOKEN, CALL_ID));
  });

  it('shows the number, the exact instant, the duration and the status (RF-23)', async () => {
    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-number').props.children).toBe('+51999999999'),
    );
    expect(screen.getByTestId('call-detail-started').props.children).toBe(
      'Inicio: 28 sep 2026, 08:05',
    );
    expect(screen.getByTestId('call-detail-duration').props.children).toBe('Duración: 01:05');
    expect(screen.getByTestId('call-detail-badge').props.children).toBe('Llamada completada');
  });

  it('shows the available transcripts and omits the missing one (RF-23)', async () => {
    fetchCallDetailMock.mockResolvedValue(
      detail({ screeningTranscript: 'Llamo por el banco' }),
    );

    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-screening-transcript').props.children).toBe(
        'Llamo por el banco',
      ),
    );
    expect(screen.queryByTestId('call-detail-voicemail-transcript')).toBeNull();
  });

  it('shows the range that rejected the call (Spec 007 RF-22)', async () => {
    fetchCallDetailMock.mockResolvedValue(
      detail({ status: 'BLOCKED_PREFIX', statusLabel: 'Prefijo bloqueado', blockedRange: '+5114' }),
    );

    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-blocked-range').props.children).toBe(
        'Bloqueado por prefijo +5114',
      ),
    );
  });

  it('shows the identity recorded at screening time (Spec 016 RF-13)', async () => {
    renderScreen();

    await waitFor(() => expect(screen.getByTestId('call-detail-identity')).toBeTruthy());
    expect(screen.getByTestId('call-detail-carrier').props.children).toBe('Operador: Claro');
    expect(screen.getByTestId('call-detail-line-type').props.children).toBe('Línea: Móvil');
    expect(screen.getByTestId('call-detail-risk').props.children).toBe('Riesgo: Medio (55)');
  });

  it('hides the identity block when the call has none (Spec 016 RF-9)', async () => {
    fetchCallDetailMock.mockResolvedValue(detail({ riskLevel: null, carrier: null }));

    renderScreen();

    await waitFor(() => expect(screen.getByTestId('call-detail-content')).toBeTruthy());
    expect(screen.queryByTestId('call-detail-identity')).toBeNull();
  });

  it('never offers a rating for a concealed caller (RF-1, RF-13)', async () => {
    fetchCallDetailMock.mockResolvedValue(detail({ originNumber: 'ANONYMOUS' }));

    const { isWhitelisted } = renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-number').props.children).toBe('Número oculto'),
    );
    expect(screen.queryByTestId('call-detail-report')).toBeNull();
    // Nothing to look up: the number is not a number.
    expect(isWhitelisted).not.toHaveBeenCalled();
  });

  it('hides the rating for a whitelisted number (RF-1, RF-14)', async () => {
    const { isWhitelisted } = renderScreen({
      isWhitelisted: jest.fn(async () => true),
    });

    await waitFor(() => expect(isWhitelisted).toHaveBeenCalledWith('+51999999999'));
    expect(screen.queryByTestId('call-detail-report')).toBeNull();
  });

  it('offers the four categories in Spanish (RF-2, RF-16)', async () => {
    renderScreen();

    await waitFor(() => expect(screen.getByTestId('call-detail-report')).toBeTruthy());

    expect(screen.getByText('Cobranza')).toBeTruthy();
    expect(screen.getByText('Ventas')).toBeTruthy();
    expect(screen.getByText('Fraude')).toBeTruthy();
    expect(screen.getByText('Delivery')).toBeTruthy();
    expect(screen.getByText('Reportar número')).toBeTruthy();
  });

  it('submits the selected category and the trimmed comment (RF-3, RF-4)', async () => {
    submitReportMock.mockResolvedValue({ replaced: false });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId('call-detail-report')).toBeTruthy());

    // Nothing selected yet: the action does nothing (RF-2).
    fireEvent.press(screen.getByTestId('call-detail-report-submit'));
    expect(submitReportMock).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId('call-detail-report-category-PHISHING_SCAM'));
    fireEvent.changeText(screen.getByTestId('call-detail-report-comment'), '  robó  ');
    fireEvent.press(screen.getByTestId('call-detail-report-submit'));

    await waitFor(() =>
      expect(submitReportMock).toHaveBeenCalledWith(ACCESS_TOKEN, {
        callId: CALL_ID,
        category: 'PHISHING_SCAM',
        comment: 'robó',
      }),
    );
  });

  it('reports an accepted submission (RF-17)', async () => {
    submitReportMock.mockResolvedValue({ replaced: false });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId('call-detail-report')).toBeTruthy());

    fireEvent.press(screen.getByTestId('call-detail-report-category-TELEMARKETING'));
    fireEvent.press(screen.getByTestId('call-detail-report-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-report-feedback').props.children).toBe(
        'Reporte registrado.',
      ),
    );
  });

  it('says when the previous report was replaced (RF-6, RF-17)', async () => {
    submitReportMock.mockResolvedValue({ replaced: true });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId('call-detail-report')).toBeTruthy());

    fireEvent.press(screen.getByTestId('call-detail-report-category-DELIVERY'));
    fireEvent.press(screen.getByTestId('call-detail-report-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-report-feedback').props.children).toBe(
        'Reporte actualizado: reemplazamos tu reporte anterior.',
      ),
    );
  });

  it('surfaces a refusal in the API’s Spanish wording (RF-14, RF-16)', async () => {
    submitReportMock.mockRejectedValue({
      response: { data: { message: 'Ese número está en tu lista blanca.' } },
    });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId('call-detail-report')).toBeTruthy());

    fireEvent.press(screen.getByTestId('call-detail-report-category-PHISHING_SCAM'));
    fireEvent.press(screen.getByTestId('call-detail-report-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-report-feedback').props.children).toBe(
        'Ese número está en tu lista blanca.',
      ),
    );
  });

  it('shows a Spanish error when the detail cannot be loaded', async () => {
    fetchCallDetailMock.mockRejectedValue(new Error('Network Error'));

    renderScreen();

    await waitFor(() =>
      expect(screen.getByTestId('call-detail-error').props.children).toBe(
        'No pudimos cargar el detalle de la llamada.',
      ),
    );
  });

  it('goes back to the history', async () => {
    const onBack = jest.fn();
    renderScreen({ onBack });
    await waitFor(() => expect(screen.getByTestId('call-detail-content')).toBeTruthy());

    fireEvent.press(screen.getByTestId('call-detail-back'));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
