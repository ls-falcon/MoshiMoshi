import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { fetchProfile, saveProfile } from '../../api/profile';
import { UserStatusScreen } from './UserStatusScreen';

jest.mock('../../api/profile', () => ({
  fetchProfile: jest.fn(),
  saveProfile: jest.fn(),
}));

const fetchProfileMock = fetchProfile as jest.MockedFunction<typeof fetchProfile>;
const saveProfileMock = saveProfile as jest.MockedFunction<typeof saveProfile>;
const TOKEN = 'access-token';

describe('UserStatusScreen (Spec 022)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchProfileMock.mockResolvedValue('AVAILABLE');
    saveProfileMock.mockImplementation(async (_token, profile) => profile);
  });

  it('shows the three profiles with their consequences (RF-1, RF-17)', async () => {
    render(<UserStatusScreen accessToken={TOKEN} />);

    await waitFor(() => expect(screen.getByText('Disponible')).toBeTruthy());
    expect(screen.getByText('Ocupado')).toBeTruthy();
    expect(screen.getByText('Estricto')).toBeTruthy();
    expect(screen.getAllByText(/buzón/).length).toBeGreaterThan(0);
  });

  it('loads the profile the cloud is applying (RF-10)', async () => {
    fetchProfileMock.mockResolvedValue('STRICT');

    render(<UserStatusScreen accessToken={TOKEN} />);

    await waitFor(() =>
      expect(screen.getByTestId('user-status-strict').props.accessibilityState).toMatchObject({
        selected: true,
      }),
    );
  });

  it('saves the selection through the authenticated endpoint (RF-12)', async () => {
    render(<UserStatusScreen accessToken={TOKEN} />);
    await waitFor(() => expect(screen.getByTestId('user-status-busy')).toBeTruthy());

    fireEvent.press(screen.getByTestId('user-status-busy'));

    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledWith(TOKEN, 'BUSY'));
  });

  it('says the cloud copy is not in force when the save fails (RF-13)', async () => {
    saveProfileMock.mockRejectedValue(new Error('offline'));

    render(<UserStatusScreen accessToken={TOKEN} />);
    await waitFor(() => expect(screen.getByTestId('user-status-strict')).toBeTruthy());

    fireEvent.press(screen.getByTestId('user-status-strict'));

    await waitFor(() => expect(screen.getByTestId('user-status-error')).toBeTruthy());
  });
});
