/**
 * Spec 009 RF-13, RF-16: keeping the backend's stored device token in step with
 * the device that is actually signed in.
 *
 * The orchestration is deliberately separated from `@react-native-firebase/
 * messaging` behind {@link FcmMessagingPort}, so the policy — register on
 * sign-in, re-register on token rotation, forget on sign-out — is unit-tested
 * without the native module. The adapter that talks to Firebase lives in
 * `firebase-messaging.ts`.
 *
 * Nothing here is on the call's critical path: a failure to register or clear a
 * token degrades to "the caller is not woken by push", never to a broken call, so
 * every network call is best-effort and never throws to the caller.
 */

/** The messaging operations this policy depends on. */
export interface FcmMessagingPort {
  /**
   * Asks the OS for permission to display notifications (Android 13+
   * `POST_NOTIFICATIONS`), resolving to whether it is granted.
   *
   * Declaring the permission in the manifest is not enough on API 33+: it must be
   * requested at runtime or the user is never prompted and every notification is
   * silently dropped. Best-effort — the caller treats any failure as "not
   * granted", never as an error.
   */
  requestPermission(): Promise<boolean>;
  /** The current registration token, or `null` when Firebase cannot mint one. */
  getToken(): Promise<string | null>;
  /** Invokes `listener` whenever FCM rotates the token; returns an unsubscribe. */
  onTokenRefresh(listener: (token: string) => void): () => void;
}

/** The two backend calls the policy needs, kept structural for testing. */
export interface DeviceTokenApi {
  registerDeviceToken(accessToken: string, token: string): Promise<void>;
  clearDeviceToken(accessToken: string): Promise<void>;
}

/** Retries while Firebase/Play Services warm up; exponent starts at 1 s. */
const TOKEN_RETRY_MAX_ATTEMPTS = 5;
const TOKEN_RETRY_BACKOFF_STEP_MS = 1_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Registers the device for the lifetime of one session.
 *
 * A fresh instance is created per session, so a token rotation is always applied
 * under the access token that was valid when the session started; re-running the
 * effect on a token change tears the old one down first.
 *
 * ## Registration is retried, never single-shot
 *
 * The store history shows sessions that ended signed in but undeliverable: a
 * Metro reload cycle cleared the token server-side and the new session's only
 * read attempt hit a `getToken()` failure (Play Services not ready after a dev
 * cold start) or a transient network error on the PATCH, and nothing ever
 * retried. The initial attempt is therefore followed by a bounded backoff
 * retry loop; only after it is exhausted does the policy settle for the token
 * rotation callback.
 */
export class DeviceTokenSync {
  private unsubscribe: (() => void) | null = null;
  private stopped = false;

  constructor(
    private readonly accessToken: string,
    private readonly messaging: FcmMessagingPort,
    private readonly api: DeviceTokenApi,
  ) {}

  /** Reads the current token and starts watching for rotations. */
  start(): void {
    this.stopped = false;
    void this.registerCurrentToken();
  }

  /**
   * Stops watching for rotations. Local only: a rebuild, reload or remount must
   * not forget the server-side token (that would leave the account undeliverable
   * until the next successful registration).
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribeOnly();
  }

  /**
   * Sign-out: stop watching **and** forget the token server-side (RF-16). This is
   * the only path that deletes the row; never call it from an unmount cleanup.
   */
  async forget(): Promise<void> {
    this.stopped = true;
    this.unsubscribeOnly();

    try {
      await this.api.clearDeviceToken(this.accessToken);
    } catch {
      // Best-effort: a failed clear is retried by the next sign-in, which
      // overwrites the token anyway.
    }
  }

  private unsubscribeOnly(): void {
    if (this.unsubscribe !== null) {
      try {
        this.unsubscribe();
      } catch {
        // An unsubscribe that throws must not stop the server-side clear.
      }
      this.unsubscribe = null;
    }
  }

  private async registerCurrentToken(): Promise<void> {
    // Ask before reading the token: on Android 13+ the notification permission
    // prompt must be shown while the user is present, and a granted permission is
    // what lets the pushed offer actually appear.
    await this.requestPermission();

    await this.registerWithBackoff();

    if (this.stopped) {
      return;
    }

    // Subscribed even when every attempt came up empty: a token can become
    // available later (permission granted, Play Services updated) and fires here.
    this.unsubscribe = this.messaging.onTokenRefresh((next) => {
      void this.push(next);
    });
  }

  /**
   * Attempts registration until it sticks or the retry budget is spent.
   *
   * Covered failures: `getToken()` rejecting while Play Services connects, a
   * token not yet minted, and a transient rejection on the backend PATCH. All
   * three previously left the session silently undeliverable.
   */
  private async registerWithBackoff(): Promise<void> {
    for (let attempt = 0; attempt < TOKEN_RETRY_MAX_ATTEMPTS; attempt += 1) {
      if (this.stopped) {
        return;
      }
      if (await this.attemptRegistration()) {
        return;
      }
      if (attempt < TOKEN_RETRY_MAX_ATTEMPTS - 1) {
        await sleep(TOKEN_RETRY_BACKOFF_STEP_MS * 2 ** attempt);
      }
    }
  }

  /** One registration round; returns whether the token reached the backend. */
  private async attemptRegistration(): Promise<boolean> {
    let token: string | null = null;
    try {
      token = await this.messaging.getToken();
    } catch {
      token = null;
    }

    if (this.stopped) {
      return true;
    }

    if (token === null || token.length === 0) {
      return false;
    }

    try {
      await this.api.registerDeviceToken(this.accessToken, token);
      return true;
    } catch {
      return false;
    }
  }

  private async requestPermission(): Promise<void> {
    try {
      await this.messaging.requestPermission();
    } catch {
      // Best-effort: a denied or failed prompt only means no visible notification;
      // a data-only push still wakes the app and runs the background handler.
    }
  }

  private async push(token: string): Promise<void> {
    if (this.stopped) {
      return;
    }
    try {
      await this.api.registerDeviceToken(this.accessToken, token);
    } catch {
      // Best-effort, as above: the next rotation or sign-in re-registers.
    }
  }
}
