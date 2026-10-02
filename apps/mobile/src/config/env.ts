/**
 * Runtime environment for the mobile app.
 *
 * `EXPO_PUBLIC_*` values are inlined by Metro at bundle time, so they are readable
 * from anywhere in the app but are also embedded in the shipped bundle. Only
 * non-secret values belong here; the Telnyx master API key never reaches the
 * client (AGENTS.md 2.4) and is obtained as a short-lived ephemeral token.
 */
const DEV_LAN_API_BASE_URL = 'http://192.168.1.38:8080';

function resolveApiBaseUrl(): string {
  const configured = process.env.EXPO_PUBLIC_API_BASE_URL?.trim();
  const base = configured && configured.length > 0 ? configured : DEV_LAN_API_BASE_URL;

  // Trailing slashes would produce `//health` in Axios request paths.
  return base.replace(/\/+$/, '');
}

export const API_BASE_URL = resolveApiBaseUrl();
