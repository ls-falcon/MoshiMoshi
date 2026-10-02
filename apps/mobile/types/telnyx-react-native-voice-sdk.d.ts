/**
 * Type shim for `@telnyx/react-native-voice-sdk`.
 *
 * The package ships only TypeScript sources (`lib/index.ts`) and that source
 * does not type-check under this app's `strict` + `DOM` settings (its own
 * `@react-native-async-storage/async-storage` import, `global`, and
 * `react-native-webrtc` vs DOM `RTCPeerConnection` mismatches). Metro compiles
 * the real sources at runtime; `tsc` resolves the bare specifier here (see the
 * `paths` mapping in `tsconfig.json`) so the app's typecheck is not blocked by
 * third-party source errors. Only the surface this app consumes is declared.
 */
export interface ClientOptions {
  login_token?: string;
  login?: string;
  password?: string;
  logLevel?: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'silent';
  debug?: boolean;
  pushNotificationDeviceToken?: string;
  pushWhenActive?: boolean;
}

export interface TelnyxCall {
  readonly id?: string;
  hangup?(): void;
}

export declare class TelnyxRTC {
  constructor(options: ClientOptions);
  readonly calls: Map<string, TelnyxCall>;
  connect(): Promise<void>;
  disconnect(fromReconnection?: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): this;
  off(event: string, listener?: (...args: unknown[]) => void): this;
}
