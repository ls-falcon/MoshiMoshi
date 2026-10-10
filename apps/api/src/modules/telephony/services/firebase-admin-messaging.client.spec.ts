import type { ConfigService } from '@nestjs/config';

import {
  FirebaseAdminMessagingClient,
  isUnregisteredTokenError,
} from './firebase-admin-messaging.client';

function config(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

const FULL = {
  FIREBASE_PROJECT_ID: 'moshimoshi-test',
  FIREBASE_CLIENT_EMAIL: 'svc@moshimoshi-test.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
};

describe('FirebaseAdminMessagingClient credentials (Spec 008 RF-1)', () => {
  it('is configured only when all three service-account values are present', () => {
    expect(FirebaseAdminMessagingClient.isConfigured(config(FULL))).toBe(true);
  });

  it('is not configured when any value is missing, so the logging port is bound', () => {
    const { FIREBASE_PRIVATE_KEY: _omit, ...withoutKey } = FULL;

    expect(FirebaseAdminMessagingClient.isConfigured(config(withoutKey))).toBe(false);
    expect(FirebaseAdminMessagingClient.isConfigured(config({}))).toBe(false);
  });
});

describe('isUnregisteredTokenError (Spec 009 RF-16)', () => {
  it('recognises the HTTP v1 and legacy "token gone" codes', () => {
    expect(
      isUnregisteredTokenError({ code: 'messaging/registration-token-not-registered' }),
    ).toBe(true);
    expect(isUnregisteredTokenError({ code: 'messaging/invalid-registration-token' })).toBe(true);
  });

  it('treats anything else as transient so a valid token is never deleted', () => {
    expect(isUnregisteredTokenError({ code: 'messaging/internal-error' })).toBe(false);
    expect(isUnregisteredTokenError(new Error('network down'))).toBe(false);
    expect(isUnregisteredTokenError(undefined)).toBe(false);
  });
});
