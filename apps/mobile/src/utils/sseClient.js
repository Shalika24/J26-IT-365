/**
 * Minimal, dependency-free Server-Sent Events client for React Native.
 *
 * React Native does not ship a native `EventSource`, so this implements the
 * subset of the EventSource API we need on top of RN's streaming XMLHttpRequest
 * (incremental `responseText` during readyState 3).
 *
 * API (mirrors the browser EventSource):
 *   const es = createEventSource(url);
 *   es.onopen = () => {};
 *   es.onerror = (err) => {};
 *   es.addEventListener('pitch-live', (e) => JSON.parse(e.data));
 *   es.close();
 *
 * Reconnection is intentionally NOT handled here — the caller (usePitchStream)
 * owns retry/backoff so it can surface CONNECTING / OFFLINE state to the UI.
 */

// Long-lived XHR streams accumulate responseText forever. Recycle the
// connection once the buffer gets large to keep memory bounded.
const MAX_BUFFER_CHARS = 1_500_000;

class XhrEventSource {
  constructor(url, { headers = {} } = {}) {
    this.url = url;
    this.headers = headers;
    this.readyState = 0; // 0 CONNECTING, 1 OPEN, 2 CLOSED
    this.onopen = null;
    this.onerror = null;
    this.onmessage = null;
    this._listeners = {};
    this._cursor = 0;
    this._pending = '';
    this._open();
  }

  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }

  removeEventListener(type, fn) {
    this._listeners[type] = (this._listeners[type] || []).filter((l) => l !== fn);
  }

  close() {
    this.readyState = 2;
    if (this._xhr) {
      this._xhr.onreadystatechange = null;
      this._xhr.onerror = null;
      try {
        this._xhr.abort();
      } catch (_) {
        /* noop */
      }
      this._xhr = null;
    }
  }

  _emit(type, event) {
    if (type === 'message' && typeof this.onmessage === 'function') this.onmessage(event);
    (this._listeners[type] || []).forEach((fn) => {
      try {
        fn(event);
      } catch (err) {
        console.warn(`[sse] listener for "${type}" threw:`, err);
      }
    });
  }

  _fail(reason) {
    if (this.readyState === 2) return;
    this.close();
    if (typeof this.onerror === 'function') this.onerror({ type: 'error', message: reason });
  }

  _open() {
    const xhr = new XMLHttpRequest();
    this._xhr = xhr;

    xhr.open('GET', this.url, true);
    xhr.setRequestHeader('Accept', 'text/event-stream');
    xhr.setRequestHeader('Cache-Control', 'no-cache');
    Object.keys(this.headers).forEach((k) => xhr.setRequestHeader(k, this.headers[k]));

    // NOTE: handlers must be attached before send() so RN enables incremental events.
    xhr.onreadystatechange = () => {
      if (this.readyState === 2) return;

      if (xhr.readyState >= 2 && this.readyState === 0) {
        if (xhr.status === 200) {
          this.readyState = 1;
          if (typeof this.onopen === 'function') this.onopen({ type: 'open' });
        } else if (xhr.status !== 0) {
          this._fail(`HTTP ${xhr.status}`);
          return;
        }
      }

      if (xhr.readyState === 3 || xhr.readyState === 4) {
        this._consume(xhr.responseText || '');
      }

      if (xhr.readyState === 4) {
        // Server ended the stream (or the network dropped) — let caller reconnect.
        this._fail(xhr.status === 0 ? 'Network error' : 'Stream closed by server');
        return;
      }

      if (this._cursor > MAX_BUFFER_CHARS) {
        this._fail('Buffer recycle');
      }
    };

    xhr.onerror = () => this._fail('Network error');
    xhr.send();
  }

  _consume(text) {
    if (text.length <= this._cursor) return;
    const chunk = text.slice(this._cursor);
    this._cursor = text.length;

    this._pending += chunk.replace(/\r\n?/g, '\n');
    const blocks = this._pending.split('\n\n');
    this._pending = blocks.pop(); // last piece may be incomplete

    blocks.forEach((block) => this._dispatchBlock(block));
  }

  _dispatchBlock(block) {
    let type = 'message';
    const dataLines = [];

    block.split('\n').forEach((line) => {
      if (!line || line.startsWith(':')) return; // comment / heartbeat
      const idx = line.indexOf(':');
      const field = idx === -1 ? line : line.slice(0, idx);
      let value = idx === -1 ? '' : line.slice(idx + 1);
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'event') type = value;
      else if (field === 'data') dataLines.push(value);
    });

    if (dataLines.length === 0) return;
    this._emit(type, { type, data: dataLines.join('\n') });
  }
}

/**
 * Uses the platform EventSource when one exists (e.g. react-native-web),
 * otherwise falls back to the XHR implementation above.
 */
export function createEventSource(url, options) {
  if (typeof global !== 'undefined' && typeof global.EventSource === 'function') {
    return new global.EventSource(url);
  }
  return new XhrEventSource(url, options);
}
