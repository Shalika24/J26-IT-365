import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { IOT_STREAM_URL } from '../config/env';
import { createEventSource } from '../utils/sseClient';
import { createPitchSimulator } from '../utils/pitchSimulator';
import { clampCents, normalizeStatus } from '../components/pitch/pitchTheme';

const HISTORY_WINDOW_MS = 15000;
const SILENCE_TIMEOUT_MS = 1500; // no pitch-live for this long => treat as silent
const MAX_FEED_ITEMS = 20;
const MAX_BACKOFF_MS = 15000;

const toNumber = (v) => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
};

const safeParse = (data) => {
  try {
    return typeof data === 'string' ? JSON.parse(data) : data || {};
  } catch (_) {
    return {};
  }
};

/** Device timestamps may be millis-since-boot; only trust epoch-looking values. */
function resolveTimestamp(ts, fallback) {
  if (typeof ts === 'number' && ts > 1e12) return ts;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function isSilentPayload(p) {
  const swara = String(p.swara ?? '').trim();
  const hz = toNumber(p.detectedHz);
  const status = String(p.status || '').toUpperCase();
  return !swara || swara === '--' || hz == null || hz <= 0 || status === 'SILENT' || status === 'SILENCE';
}

let feedSeq = 0;

/**
 * usePitchStream — subscribes to the Spring Boot IoT SSE stream.
 *
 * Named events:
 *   connected     { message, timestamp }                                -> LIVE
 *   pitch-live    { deviceId, saHz, detectedHz, swara, cents, status }  -> live tuner + 15 s history
 *   ai-feedback   { ...pitch fields, oledTip, fullFeedback, timestamp } -> AI coach feed
 *   pitch-feedback (alias emitted by the current IotController)
 *
 * Returns connection state, the live reading, rolling history, AI feed and a
 * Demo Mode toggle that drives the same handlers from a local simulator.
 */
export default function usePitchStream({ url = IOT_STREAM_URL } = {}) {
  const [connectionStatus, setConnectionStatus] = useState('CONNECTING');
  const [isSimulating, setIsSimulating] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState !== 'background');
  const [device, setDevice] = useState({ deviceId: null, saHz: null });
  const [live, setLive] = useState(null);
  const [history, setHistory] = useState([]);
  const [feed, setFeed] = useState([]);
  const [retryInMs, setRetryInMs] = useState(null);

  const historyRef = useRef([]);
  const liveRef = useRef(null);
  const silenceTimerRef = useRef(null);
  const sourceRef = useRef('live'); // 'live' | 'demo' — tags feed cards

  // ---------- event handlers (stable; only touch refs + setters) ----------

  const markSilent = useCallback(() => {
    setLive((prev) =>
      prev ? { ...prev, swara: null, detectedHz: null, cents: null, status: 'SILENT', silent: true } : prev,
    );
  }, []);

  const handlePitchLive = useCallback(
    (raw) => {
      const p = safeParse(raw);
      const now = Date.now();
      const silent = isSilentPayload(p);
      const cents = silent ? null : toNumber(p.cents);
      const status = silent ? 'SILENT' : normalizeStatus(p.status, cents);
      const saHz = toNumber(p.saHz);

      setDevice((prev) =>
        prev.deviceId === (p.deviceId || prev.deviceId) && prev.saHz === (saHz ?? prev.saHz)
          ? prev
          : { deviceId: p.deviceId || prev.deviceId, saHz: saHz ?? prev.saHz },
      );

      const reading = {
        deviceId: p.deviceId || null,
        saHz,
        swara: silent ? null : String(p.swara),
        detectedHz: silent ? null : toNumber(p.detectedHz),
        cents,
        status,
        silent,
        receivedAt: now,
      };
      if (!silent) liveRef.current = reading;
      setLive(reading);

      const cutoff = now - HISTORY_WINDOW_MS - 1000;
      const next = historyRef.current.filter((pt) => pt.t >= cutoff);
      next.push({ t: now, cents: cents == null ? null : clampCents(cents), status });
      historyRef.current = next;
      setHistory(next);

      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = setTimeout(markSilent, SILENCE_TIMEOUT_MS);
    },
    [markSilent],
  );

  const handleFeedback = useCallback((raw) => {
    const p = safeParse(raw);
    const now = Date.now();
    const last = liveRef.current || {};
    // The current backend `pitch-feedback` payload omits pitch context — fall back
    // to the most recent voiced live reading so the card is still informative.
    const cents = toNumber(p.cents) ?? last.cents ?? null;
    const item = {
      id: `fb-${now}-${feedSeq++}`,
      receivedAt: resolveTimestamp(p.timestamp, now),
      deviceId: p.deviceId || last.deviceId || null,
      saHz: toNumber(p.saHz) ?? last.saHz ?? null,
      swara: p.swara || last.swara || '--',
      detectedHz: toNumber(p.detectedHz) ?? last.detectedHz ?? null,
      cents,
      status: normalizeStatus(p.status, cents),
      oledTip: p.oledTip || '',
      fullFeedback: p.fullFeedback || p.oledTip || 'No feedback text received.',
      isDemo: sourceRef.current === 'demo',
    };
    setFeed((prev) => [item, ...prev].slice(0, MAX_FEED_ITEMS));
  }, []);

  // ---------- pause the stream while the app is backgrounded ----------

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppActive(s === 'active'));
    return () => sub.remove();
  }, []);

  // ---------- reset live state when switching between hardware / demo ----------

  useEffect(() => {
    sourceRef.current = isSimulating ? 'demo' : 'live';
    historyRef.current = [];
    liveRef.current = null;
    setHistory([]);
    setLive(null);
  }, [isSimulating]);

  // ---------- real SSE connection with exponential-backoff reconnect ----------

  useEffect(() => {
    if (isSimulating || !appActive) {
      setConnectionStatus(isSimulating ? 'DEMO' : 'OFFLINE');
      setRetryInMs(null);
      return undefined;
    }

    let disposed = false;
    let es = null;
    let retryTimer = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setConnectionStatus('CONNECTING');
      setRetryInMs(null);

      es = createEventSource(url);

      es.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setConnectionStatus('LIVE');
      };

      es.addEventListener('connected', () => {
        if (disposed) return;
        attempt = 0;
        setConnectionStatus('LIVE');
      });
      es.addEventListener('pitch-live', (e) => !disposed && handlePitchLive(e.data));
      es.addEventListener('ai-feedback', (e) => !disposed && handleFeedback(e.data));
      es.addEventListener('pitch-feedback', (e) => !disposed && handleFeedback(e.data));

      es.onerror = () => {
        if (es) es.close();
        es = null;
        if (disposed) return;
        const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
        attempt += 1;
        setConnectionStatus('OFFLINE');
        setRetryInMs(delay);
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (es) es.close();
      es = null;
    };
  }, [url, isSimulating, appActive, handlePitchLive, handleFeedback]);

  // ---------- demo simulator ----------

  useEffect(() => {
    if (!isSimulating || !appActive) return undefined;
    const sim = createPitchSimulator({ onPitch: handlePitchLive, onFeedback: handleFeedback });
    sim.start();
    return () => sim.stop();
  }, [isSimulating, appActive, handlePitchLive, handleFeedback]);

  // ---------- cleanup ----------

  useEffect(
    () => () => {
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    },
    [],
  );

  const toggleSimulation = useCallback(() => setIsSimulating((v) => !v), []);
  const clearFeed = useCallback(() => setFeed([]), []);

  return {
    connectionStatus, // 'LIVE' | 'CONNECTING' | 'OFFLINE' | 'DEMO'
    retryInMs,
    isSimulating,
    toggleSimulation,
    setSimulating: setIsSimulating,
    deviceId: device.deviceId,
    saHz: device.saHz,
    live,
    history,
    historyWindowMs: HISTORY_WINDOW_MS,
    feed,
    clearFeed,
    streamUrl: url,
  };
}
