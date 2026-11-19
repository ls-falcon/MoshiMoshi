/**
 * Spec 008 RF-9, RF-10, RF-18, RF-20: earpiece versus loudspeaker.
 *
 * The native switch is a port. `react-native-incall-manager` or an Android
 * `AudioManager` module is required to perform it, and neither is installed here;
 * the manager holds the *policy* (which route, what the control is called, what
 * happens when the native call fails) so the screen logic is final regardless.
 */

/** The native audio-route switch. */
export interface AudioRoutePort {
  setSpeakerEnabled(enabled: boolean): Promise<void>;
}

export type AudioRoute = 'earpiece' | 'speaker';

export class AudioRouteManager {
  private current: AudioRoute = 'earpiece';

  constructor(private readonly port: AudioRoutePort) {}

  get route(): AudioRoute {
    return this.current;
  }

  /**
   * RF-10: change the output route.
   *
   * A native failure must not throw: audio focus can legitimately be denied while
   * another app holds it, and the call is still live. The route is left
   * unchanged and the caller receives false, so the UI does not claim a switch
   * that did not happen.
   */
  async setSpeakerEnabled(enabled: boolean): Promise<boolean> {
    try {
      await this.port.setSpeakerEnabled(enabled);
      this.current = enabled ? 'speaker' : 'earpiece';
      return true;
    } catch {
      return false;
    }
  }

  /** RF-20: the control's Spanish label for the current route. */
  get label(): string {
    return this.current === 'speaker' ? 'Altavoz activado' : 'Altavoz';
  }
}