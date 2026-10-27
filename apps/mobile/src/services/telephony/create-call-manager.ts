import { answerCall, declineCall } from '../../api/calls';
import type { AudioRoutePort } from '../audio/audio-route-manager';
import { TelnyxVoiceSession } from './telnyx-voice-session';
import { NOOP_FOREGROUND_CALL, WebRtcCallManager } from './webrtc-call-manager';

/**
 * Spec 014 Task 4: assembles the live {@link WebRtcCallManager} the in-call
 * screen drives.
 *
 * This is the composition root of the media path, so it is the only place that
 * knows all four ports at once. Each port is deliberately thin:
 *
 * - **Session** — {@link TelnyxVoiceSession}, the real Telnyx SDK adapter
 *   (Task 3). With the backend-dialled device leg, the session only registers
 *   and answers what the backend places; it never dials a destination itself.
 * - **Audio route** — a no-op until a native route module ships; the manager's
 *   policy (labels, reset-on-teardown) is already final, so this is a later swap.
 * - **Failure (RF-21)** — asks the backend to apologise to the caller and hang
 *   up; the mobile client maps that to the decline endpoint, which releases the
 *   caller under exactly the state the failure describes.
 * - **Answer (RF-4/RF-17)** — the consent POST. No leg id and no credential are
 *   sent: the backend recovers the registration it issued and dials the
 *   device itself.
 * - **Foreground (Spec 009 RF-20)** — deferred by Spec 014; a no-op for now.
 */

const noopAudioRoute: AudioRoutePort = {
  setSpeakerEnabled: async () => undefined,
};

export function createCallManager(accessToken: string): WebRtcCallManager {
  const session = new TelnyxVoiceSession({
    getAccessToken: () => accessToken,
  });

  return new WebRtcCallManager(
    session,
    noopAudioRoute,
    {
      apologyAndTerminate: async (callControlId) => {
        await declineCall(accessToken, callControlId);
      },
    },
    NOOP_FOREGROUND_CALL,
    {
      reportAnswered: async (callControlId) => {
        await answerCall(accessToken, callControlId);
      },
    },
  );
}
