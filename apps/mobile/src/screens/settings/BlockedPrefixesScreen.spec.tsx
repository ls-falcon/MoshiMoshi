import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import {
  createBlockedPrefix,
  deleteBlockedPrefix,
  fetchBlockedPrefixes,
} from '../../api/calls';
import { BlockedPrefixesScreen } from './BlockedPrefixesScreen';

jest.mock('../../api/calls', () => ({
  fetchBlockedPrefixes: jest.fn(),
  createBlockedPrefix: jest.fn(),
  deleteBlockedPrefix: jest.fn(),
}));

const fetchMock = fetchBlockedPrefixes as jest.MockedFunction<typeof fetchBlockedPrefixes>;
const createMock = createBlockedPrefix as jest.MockedFunction<typeof createBlockedPrefix>;
const deleteMock = deleteBlockedPrefix as jest.MockedFunction<typeof deleteBlockedPrefix>;

const TOKEN = 'access-token';

const PE_RULE = {
  prefixId: 1,
  countryCode: 'PE',
  prefix: '14',
  blockedNumber: '+5114',
  isDefault: false,
};
const US_RULE = {
  prefixId: 2,
  countryCode: 'US',
  prefix: '800',
  blockedNumber: '+1800',
  isDefault: false,
};

function selectCountry(code: string) {
  fireEvent.press(screen.getByTestId('prefix-add-country-trigger'));
  fireEvent.press(screen.getByTestId(`prefix-add-country-option-${code}`));
}

describe('BlockedPrefixesScreen (Spec 007 RF-15, RF-16, RF-17, RF-20)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockResolvedValue([PE_RULE, US_RULE]);
    createMock.mockResolvedValue(PE_RULE);
    deleteMock.mockResolvedValue(undefined);
  });

  function renderScreen() {
    const onBack = jest.fn();
    // Injected so the screen's local SQLite write is observable in tests without
    // pulling in the native module.
    const persistPrefixes = jest.fn().mockResolvedValue(undefined);
    render(
      <BlockedPrefixesScreen
        accessToken={TOKEN}
        onBack={onBack}
        persistPrefixes={persistPrefixes}
      />,
    );
    return { onBack, persistPrefixes };
  }

  describe('list (RF-15)', () => {
    it('loads the rules from the backend on mount (RF-13)', async () => {
      renderScreen();

      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(TOKEN));
    });

    it('renders each blocked range (RF-15)', async () => {
      renderScreen();

      await waitFor(() => expect(screen.getByText('+5114')).toBeTruthy());
      expect(screen.getByText('+1800')).toBeTruthy();
    });

    it('groups the rules by country (RF-15)', async () => {
      renderScreen();

      await waitFor(() => expect(screen.getByTestId('prefix-group-PE')).toBeTruthy());
      expect(screen.getByTestId('prefix-group-US')).toBeTruthy();
      // Each row sits inside its country group rather than in one flat list.
      expect(screen.getByText('+5114')).toBeTruthy();
    });

    it('shows the specified Spanish empty state (edge case)', async () => {
      fetchMock.mockResolvedValue([]);

      renderScreen();

      await waitFor(() =>
        expect(screen.getByText('No tienes prefijos bloqueados')).toBeTruthy(),
      );
    });

    it('shows a Spanish message when the list cannot be loaded', async () => {
      fetchMock.mockRejectedValue(new Error('offline'));

      renderScreen();

      await waitFor(() =>
        expect(screen.getByTestId('prefixes-error').props.children).toBe(
          'No pudimos cargar tus prefijos bloqueados.',
        ),
      );
      expect(screen.getByTestId('prefixes-retry-button')).toBeTruthy();
    });
  });

  describe('add modal (RF-16)', () => {
    it('is closed until the add action is used', () => {
      renderScreen();

      expect(screen.queryByTestId('prefix-add-country-trigger')).toBeNull();
    });

    it('opens with a country and a digits field (RF-16)', async () => {
      renderScreen();
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());

      fireEvent.press(screen.getByTestId('prefixes-add-button'));

      expect(screen.getByTestId('prefix-add-country-trigger')).toBeTruthy();
      expect(screen.getByTestId('prefix-add-digits-input')).toBeTruthy();
    });

    it('creates the rule and refreshes the list (RF-1)', async () => {
      renderScreen();
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());

      fireEvent.press(screen.getByTestId('prefixes-add-button'));
      selectCountry('PE');
      fireEvent.changeText(screen.getByTestId('prefix-add-digits-input'), '14');
      await fireEvent.press(screen.getByTestId('prefix-add-submit-button'));

      await waitFor(() => expect(createMock).toHaveBeenCalledWith(TOKEN, 'PE', '14'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    });

    it('surfaces the API rejection in Spanish (RF-20)', async () => {
      createMock.mockRejectedValue({
        response: { data: { message: 'Este prefijo ya está registrado para ese país.' } },
      });
      renderScreen();
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());

      fireEvent.press(screen.getByTestId('prefixes-add-button'));
      selectCountry('PE');
      fireEvent.changeText(screen.getByTestId('prefix-add-digits-input'), '14');
      await fireEvent.press(screen.getByTestId('prefix-add-submit-button'));

      await waitFor(() =>
        expect(screen.getByTestId('prefix-add-error').props.children).toBe(
          'Este prefijo ya está registrado para ese país.',
        ),
      );
    });

    it('blocks submission without both fields, in Spanish (RF-16)', async () => {
      renderScreen();
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());

      fireEvent.press(screen.getByTestId('prefixes-add-button'));
      await fireEvent.press(screen.getByTestId('prefix-add-submit-button'));

      expect(createMock).not.toHaveBeenCalled();
      expect(screen.getByTestId('prefix-add-error').props.children).toContain('prefijo');
    });

    it('can be dismissed without saving', async () => {
      renderScreen();
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());

      fireEvent.press(screen.getByTestId('prefixes-add-button'));
      fireEvent.changeText(screen.getByTestId('prefix-add-digits-input'), '14');
      await fireEvent.press(screen.getByTestId('prefix-add-cancel-button'));

      expect(createMock).not.toHaveBeenCalled();
      expect(screen.queryByTestId('prefix-add-digits-input')).toBeNull();
    });
  });

  describe('delete (RF-17)', () => {
    it('removes a rule and refreshes (RF-17)', async () => {
      renderScreen();
      await waitFor(() => expect(screen.getByTestId('prefix-row-1')).toBeTruthy());

      await fireEvent.press(screen.getByTestId('prefix-delete-1'));

      await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(TOKEN, 1));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    });

    it('reports a failed deletion in Spanish', async () => {
      deleteMock.mockRejectedValue({
        response: { data: { message: 'Prefijo bloqueado no encontrado.' } },
      });
      renderScreen();
      await waitFor(() => expect(screen.getByTestId('prefix-row-1')).toBeTruthy());

      await fireEvent.press(screen.getByTestId('prefix-delete-1'));

      await waitFor(() =>
        expect(screen.getByTestId('prefixes-error').props.children).toBe(
          'Prefijo bloqueado no encontrado.',
        ),
      );
    });
  });

  describe('navigation (RF-15)', () => {
    it('calls onBack when the header action is pressed', async () => {
      const { onBack } = renderScreen();

      fireEvent.press(screen.getByTestId('prefixes-back-button'));

      expect(onBack).toHaveBeenCalledTimes(1);
    });
  });
});

describe('BlockedPrefixesScreen local persistence (Spec 007 RF-14)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    createMock.mockResolvedValue(PE_RULE);
    deleteMock.mockResolvedValue(undefined);
  });

  function setup() {
    const persistPrefixes = jest.fn().mockResolvedValue(undefined);
    render(
      <BlockedPrefixesScreen
        accessToken={TOKEN}
        persistPrefixes={persistPrefixes}
      />,
    );
    return { persistPrefixes };
  }

  it('mirrors the list into local storage after the initial load', async () => {
    fetchMock.mockResolvedValue([PE_RULE, US_RULE]);
    const { persistPrefixes } = setup();

    await waitFor(() => expect(persistPrefixes).toHaveBeenCalled());
    expect(persistPrefixes).toHaveBeenCalledWith([PE_RULE, US_RULE]);
  });

  it('persists the refreshed list after a successful add', async () => {
    fetchMock.mockResolvedValueOnce([PE_RULE]).mockResolvedValue([PE_RULE, US_RULE]);
    const { persistPrefixes } = setup();
    await waitFor(() => expect(persistPrefixes).toHaveBeenCalledTimes(1));

    fireEvent.press(screen.getByTestId('prefixes-add-button'));
    selectCountry('US');
    fireEvent.changeText(screen.getByTestId('prefix-add-digits-input'), '800');
    await fireEvent.press(screen.getByTestId('prefix-add-submit-button'));

    await waitFor(() => expect(persistPrefixes).toHaveBeenCalledTimes(2));
    expect(persistPrefixes).toHaveBeenLastCalledWith([PE_RULE, US_RULE]);
  });

  it('persists the refreshed list after a successful delete', async () => {
    fetchMock.mockResolvedValueOnce([PE_RULE, US_RULE]).mockResolvedValue([PE_RULE]);
    const { persistPrefixes } = setup();
    await waitFor(() => expect(screen.getByTestId('prefix-row-1')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('prefix-delete-1'));

    await waitFor(() => expect(persistPrefixes).toHaveBeenCalledTimes(2));
    expect(persistPrefixes).toHaveBeenLastCalledWith([PE_RULE]);
  });

  it('does not persist when the add was rejected', async () => {
    fetchMock.mockResolvedValue([PE_RULE]);
    createMock.mockRejectedValue({ response: { data: { message: 'redundante' } } });
    const { persistPrefixes } = setup();
    await waitFor(() => expect(persistPrefixes).toHaveBeenCalledTimes(1));

    fireEvent.press(screen.getByTestId('prefixes-add-button'));
    selectCountry('PE');
    fireEvent.changeText(screen.getByTestId('prefix-add-digits-input'), '14');
    await fireEvent.press(screen.getByTestId('prefix-add-submit-button'));

    await waitFor(() => expect(screen.getByTestId('prefix-add-error')).toBeTruthy());
    expect(persistPrefixes).toHaveBeenCalledTimes(1);
  });

  it('still renders the list when the local write fails', async () => {
    // The backend already accepted the change, so a local failure must not be
    // surfaced as an error for an operation that succeeded.
    const persistPrefixes = jest.fn().mockRejectedValue(new Error('disk full'));
    fetchMock.mockResolvedValue([PE_RULE]);
    render(<BlockedPrefixesScreen accessToken={TOKEN} persistPrefixes={persistPrefixes} />);

    await waitFor(() => expect(screen.getByText('+5114')).toBeTruthy());
  });
});