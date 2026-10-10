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

/**
 * Registers the device for the lifetime of one session.
 *
 * A fresh instance is created per session, so a token rotation is always applied
 * under the access token that was valid when the session started; re-running the
 * effect on a token change tears the old one down first.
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
   * Stops watching and forgets the token server-side (RF-16).
   *
   * Clearing is what makes a signed-out device stop receiving offers; a stale
   * token that still resolves would wake the wrong handset.
   */
  async stop(): Promise<void> {
    this.stopped = true;

    if (this.unsubscribe !== null) {
      try {
        this.unsubscribe();
      } catch {
        // An unsubscribe that throws must not stop the server-side clear.
      }
      this.unsubscribe = null;
    }

    try {
      await this.api.clearDeviceToken(this.accessToken);
    } catch {
      // Best-effort: a failed clear is retried by the next sign-in, which
      // overwrites the token anyway.
    }
  }

  private async registerCurrentToken(): Promise<void> {
    // Ask before reading the token: on Android 13+ the notification permission
    // prompt must be shown while the user is present, and a granted permission is
    // what lets the pushed offer actually appear.
    await this.requestPermission();

    let token: string | null = null;
    try {
      token = await this.messaging.getToken();
    } catch {
      token = null;
    }

    if (this.stopped) {
      return;
    }

    if (token !== null && token.length > 0) {
      await this.push(token);
    }

    if (this.stopped) {
      return;
    }

    // Subscribed even when the first read returned nothing: a token can become
    // available later (permission granted, Play Services updated) and fires here.
    this.unsubscribe = this.messaging.onTokenRefresh((next) => {
      void this.push(next);
    });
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
