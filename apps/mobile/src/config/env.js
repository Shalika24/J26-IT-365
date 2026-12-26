import { Platform } from 'react-native';

/**
 * Runtime environment configuration.
 *
 * API_BASE_URL resolution order:
 *   1. process.env.API_BASE_URL  (if injected by a babel env plugin / CI)
 *   2. global.API_BASE_URL       (can be set at app start for quick device testing)
 *   3. Platform default — Android emulator reaches the host via 10.0.2.2,
 *      everything else falls back to http://localhost:8080.
 */
const fromProcessEnv =
  typeof process !== 'undefined' && process.env ? process.env.API_BASE_URL : undefined;

const fromGlobal = typeof global !== 'undefined' ? global.API_BASE_URL : undefined;

const PLATFORM_DEFAULT = Platform.select({
  android: 'http://192.168.137.1:8080',
  ios: 'http://192.168.137.1:8080',
  default: 'http://192.168.137.1:8080',
});

export const API_BASE_URL = String(fromProcessEnv || fromGlobal || PLATFORM_DEFAULT).replace(/\/+$/, '');

export const IOT_STREAM_URL = `${API_BASE_URL}/api/v1/iot/stream`;
export const IOT_SESSION_CONTEXT_URL = `${API_BASE_URL}/api/v1/iot/session-context`;
export const COACH_ASK_URL = `${API_BASE_URL}/api/v1/coach/ask`;
