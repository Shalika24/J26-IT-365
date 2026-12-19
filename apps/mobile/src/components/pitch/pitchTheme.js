import { Platform } from 'react-native';

/**
 * Shared design tokens for the Pitch Practice Monitor.
 * Base palette mirrors HomeScreen.js (#121212 / #1a1a1a cards, cyan + violet accents);
 * status colours mirror the ESP32-S3 WS2812B LED strip.
 */
export const COLORS = {
  bg: '#121212',
  card: '#1a1a1a',
  cardInner: '#151515',
  border: '#2a2a2a',
  borderStrong: '#333',
  text: '#fff',
  textSoft: '#ddd',
  textMuted: '#aaa',
  textDim: '#888',
  cyan: '#00e5ff',
  violet: '#c074ff',
  lavender: '#d6a3ff',

  flat: '#4d8dff',
  inTune: '#10b981',
  inTuneBright: '#34d399',
  sharp: '#ff6b6b',
  silent: '#555',

  live: '#22c55e',
  connecting: '#ffab00',
  offline: '#6b6b6b', // keep 6-digit hex: status bar appends alpha suffixes
  demo: '#c074ff',
};

export const IN_TUNE_THRESHOLD = 10; // ±cents
export const GAUGE_RANGE = 50; // ±cents

export const STATUS_META = {
  FLAT: { label: 'FLAT', color: COLORS.flat, tint: 'rgba(77,141,255,0.14)', border: 'rgba(77,141,255,0.4)' },
  IN_TUNE: { label: 'IN TUNE', color: COLORS.inTuneBright, tint: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.45)' },
  SHARP: { label: 'SHARP', color: COLORS.sharp, tint: 'rgba(255,107,107,0.14)', border: 'rgba(255,107,107,0.4)' },
  SILENT: { label: 'SILENT', color: COLORS.textDim, tint: 'rgba(255,255,255,0.05)', border: '#333' },
};

export const CONNECTION_META = {
  LIVE: { label: 'LIVE', color: COLORS.live, pulse: true },
  CONNECTING: { label: 'CONNECTING', color: COLORS.connecting, pulse: true },
  OFFLINE: { label: 'OFFLINE', color: COLORS.offline, pulse: false },
  DEMO: { label: 'DEMO', color: COLORS.demo, pulse: true },
};

export const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

export const clampCents = (c) => Math.max(-GAUGE_RANGE, Math.min(GAUGE_RANGE, c));

/** Status derived from cents using the same thresholds as the hardware LED strip. */
export function statusFromCents(cents) {
  if (cents == null || !Number.isFinite(cents)) return 'SILENT';
  if (cents < -IN_TUNE_THRESHOLD) return 'FLAT';
  if (cents > IN_TUNE_THRESHOLD) return 'SHARP';
  return 'IN_TUNE';
}

/** Accepts backend variants ("IN_TUNE", "in-tune", "In Tune", ...) and falls back to cents. */
export function normalizeStatus(status, cents) {
  const s = String(status || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (s === 'FLAT' || s === 'SHARP' || s === 'IN_TUNE') return s;
  if (s === 'INTUNE' || s === 'OK' || s === 'TUNED') return 'IN_TUNE';
  if (s === 'SILENT' || s === 'SILENCE' || s === 'NONE' || s === 'NO_SIGNAL') return 'SILENT';
  return statusFromCents(cents);
}

export const getStatusMeta = (status) => STATUS_META[status] || STATUS_META.SILENT;

export function formatCents(cents) {
  if (cents == null || !Number.isFinite(cents)) return '--';
  const r = Math.round(cents);
  return `${r > 0 ? '+' : ''}${r}c`;
}

export function formatHz(hz, digits = 1) {
  if (hz == null || !Number.isFinite(hz) || hz <= 0) return '--';
  return hz.toFixed(digits);
}

const pad = (n) => String(n).padStart(2, '0');
export function formatClock(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
