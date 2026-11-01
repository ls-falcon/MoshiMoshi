import { fireEvent, render, screen } from '@testing-library/react-native';

import { VoicemailPlayerScreen } from './VoicemailPlayerScreen';

const mockPlay = jest.fn();
const mockPause = jest.fn();
let mockPlaying = false;

jest.mock('expo-audio', () => ({
  useAudioPlayer: () => ({ play: mockPlay, pause: mockPause }),
  useAudioPlayerStatus: () => ({ playing: mockPlaying }),
}));

function renderScreen(overrides: Partial<Parameters<typeof VoicemailPlayerScreen>[0]> = {}) {
  return render(
    <VoicemailPlayerScreen
      voicemailId={1}
      callerNumber="+51999999999"
      transcript="Hola, llamo por el pedido."
      onBack={jest.fn()}
      onDelete={jest.fn()}
      {...overrides}
    />,
  );
}

describe('VoicemailPlayerScreen (Spec 019)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPlaying = false;
  });

  it('shows the caller and the stored transcript (RF-13, RF-14)', () => {
    renderScreen();

    expect(screen.getByText('+51999999999')).toBeTruthy();
    expect(screen.getByText('Hola, llamo por el pedido.')).toBeTruthy();
  });

  it('plays the local file from the control (RF-12)', () => {
    renderScreen();

    fireEvent.press(screen.getByTestId('voicemail-player-play'));

    expect(mockPlay).toHaveBeenCalledTimes(1);
    expect(mockPause).not.toHaveBeenCalled();
  });

  it('autoplays when opened from a notification (RF-13)', () => {
    renderScreen({ autoPlay: true });

    expect(mockPlay).toHaveBeenCalledTimes(1);
  });

  it('does not autoplay when opened from the inbox (RF-13)', () => {
    renderScreen();

    expect(mockPlay).not.toHaveBeenCalled();
  });

  it('labels the control with the opposite action while audio plays', () => {
    mockPlaying = true;

    renderScreen();

    expect(screen.getByText('Pausar')).toBeTruthy();
    fireEvent.press(screen.getByTestId('voicemail-player-play'));
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  it('asks the parent to delete the audio and the transcript (RF-16)', () => {
    const onDelete = jest.fn();

    renderScreen({ onDelete });

    fireEvent.press(screen.getByTestId('voicemail-player-delete'));

    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
