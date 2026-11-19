import { requireOptionalNativeModule } from 'expo';

import type { AudioRoutePort } from './audio-route-manager';

/**
 * Spec 008 RF-9/RF-10: the JS side of the local `audio-route` Expo module.
 *
 * The module exists only in a development or production build, not in Expo Go
 * or Jest. When it is absent the port throws, and `AudioRouteManager` leaves the
 * route unchanged, so the screen never shows a speaker state the device did not
 * reach.
 */

interface NativeAudioRouteModule {
  /** Returns the route the platform actually applied. */
  setSpeakerEnabled(enabled: boolean): Promise<boolean>;
}

const nativeModule =
  requireOptionalNativeModule<NativeAudioRouteModule>('AudioRoute');

export const nativeAudioRoute: AudioRoutePort = {
  async setSpeakerEnabled(enabled: boolean): Promise<void> {
    if (nativeModule === null) {
      throw new Error('The native audio route module is not available.');
    }

    const applied = await nativeModule.setSpeakerEnabled(enabled);
    if (!applied) {
      throw new Error(
        `The audio route could not be changed to ${enabled ? 'speaker' : 'earpiece'}.`,
      );
    }
  },
};
