import type { VoicemailSummary } from '@moshimoshi/shared';
import { ensureLocalVoicemail, fetchVoicemails } from '../../api/voicemails';

/**
 * Spec 019 RF-13, RF-27: download every pending voicemail without waiting for
 * the user to open it.
 *
 * The push is sent when the transcript exists, which can be a moment before
 * `call.recording.saved` stores the provider reference. A single short retry
 * covers that race; a device that is offline keeps the pending state and the
 * next sweep retries it.
 */

/** How long to wait for the provider reference before the one retry. */
export const PENDING_RETRY_DELAY_MS = 3_000;

let inFlight: Promise<number[]> | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Downloads every `PENDING_DOWNLOAD` message and returns the ids that now have
 * their audio on disk. Concurrent callers share one sweep.
 */
export function downloadPendingVoicemails(accessToken: string): Promise<number[]> {
  if (inFlight !== null) {
    return inFlight;
  }

  inFlight = run(accessToken).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function run(accessToken: string): Promise<number[]> {
  const items = await fetchVoicemails(accessToken);
  const pending = items.filter((item) => item.status === 'PENDING_DOWNLOAD');
  if (pending.length === 0) {
    return [];
  }

  const downloaded: number[] = [];
  const failed: VoicemailSummary[] = [];

  for (const item of pending) {
    if (await downloadOne(accessToken, item)) {
      downloaded.push(item.voicemailId);
    } else {
      failed.push(item);
    }
  }

  if (failed.length === 0) {
    return downloaded;
  }

  await delay(PENDING_RETRY_DELAY_MS);
  for (const item of failed) {
    if (await downloadOne(accessToken, item)) {
      downloaded.push(item.voicemailId);
    }
  }

  return downloaded;
}

async function downloadOne(
  accessToken: string,
  item: VoicemailSummary,
): Promise<boolean> {
  try {
    await ensureLocalVoicemail(accessToken, item.voicemailId, item.status);
    return true;
  } catch {
    return false;
  }
}

/** Test seam: clears the shared sweep. */
export function resetVoicemailDownloadsForTests(): void {
  inFlight = null;
}
