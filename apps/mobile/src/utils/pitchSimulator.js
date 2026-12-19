/**
 * Demo-mode pitch simulator.
 *
 * Emits payloads shaped exactly like the Spring Boot SSE events so the UI can be
 * exercised with the ESP32-S3 unplugged:
 *   - pitch-live  every 200 ms (same cadence as the firmware)
 *   - ai-feedback every ~9 s   (as if Button 2 was pressed)
 */

const DEVICE_ID = 'esp32-naada-01';
const SA_HZ = 261.6;
const TICK_MS = 200;
const NOTE_MS = 2600;
const GAP_MS = 600;
const FEEDBACK_EVERY_MS = 9000;
const FIRST_FEEDBACK_MS = 3500;

// Just-intonation ratios for an ascending practice scale (Sa Ri2 Ga3 Ma1 Pa Da2 Ni3 Sa).
const SCALE = [
  { swara: 'Sa', ratio: 1 },
  { swara: 'Ri2', ratio: 9 / 8 },
  { swara: 'Ga3', ratio: 5 / 4 },
  { swara: 'Ma1', ratio: 4 / 3 },
  { swara: 'Pa', ratio: 3 / 2 },
  { swara: 'Da2', ratio: 5 / 3 },
  { swara: 'Ni3', ratio: 15 / 8 },
  { swara: 'Sa', ratio: 2 },
];

const rand = (min, max) => min + Math.random() * (max - min);

function statusOf(cents) {
  if (cents < -10) return 'FLAT';
  if (cents > 10) return 'SHARP';
  return 'IN_TUNE';
}

function feedbackFor({ swara, cents, status }) {
  const abs = Math.abs(cents);
  if (status === 'FLAT') {
    return `Your ${swara} is sitting about ${abs} cents flat. Lift the soft palate and add a little more breath support from the diaphragm — imagine the note arriving from slightly above instead of reaching up to it.`;
  }
  if (status === 'SHARP') {
    return `${swara} is drifting ${abs} cents sharp. Release tension in the jaw and throat, and let steady breath — not pressure — carry the pitch. Settle gently onto the swara rather than pushing.`;
  }
  return `Beautiful — ${swara} is locked within ${abs} cents of the target. Hold it for a full four-beat count with an even tone to build muscle memory, then glide to the next swara without scooping.`;
}

function oledTipFrom(text) {
  const t = text.replace(/[\r\n"]+/g, ' ').trim();
  return t.length > 38 ? `${t.slice(0, 35)}...` : t;
}

export function createPitchSimulator({ onPitch, onFeedback }) {
  let timer = null;
  let elapsed = 0;
  let noteIdx = 0;
  let noteClock = 0;
  let cents = 0;
  let target = 0;
  let lastFeedbackAt = FIRST_FEEDBACK_MS - FEEDBACK_EVERY_MS;
  let lastVoiced = null;

  const startNote = () => {
    noteClock = 0;
    cents = Math.round(rand(-38, 38)); // student attacks the note off-pitch…
    target = rand(-6, 6); // …and corrects towards the centre
  };

  const tick = () => {
    elapsed += TICK_MS;
    noteClock += TICK_MS;

    if (noteClock > NOTE_MS + GAP_MS) {
      noteIdx = (noteIdx + 1) % SCALE.length;
      startNote();
    }

    const voiced = noteClock <= NOTE_MS;
    const note = SCALE[noteIdx];
    let payload;

    if (voiced) {
      cents += (target - cents) * 0.18 + rand(-3.5, 3.5);
      // occasional wobble so the graph isn't too perfect
      if (Math.random() < 0.04) cents += rand(-14, 14);
      const c = Math.round(Math.max(-60, Math.min(60, cents)));
      const detectedHz = SA_HZ * note.ratio * Math.pow(2, c / 1200);
      payload = {
        deviceId: DEVICE_ID,
        saHz: SA_HZ,
        detectedHz: Math.round(detectedHz * 10) / 10,
        swara: note.swara,
        cents: c,
        status: statusOf(c),
        timestamp: Date.now(),
      };
      lastVoiced = payload;
    } else {
      payload = {
        deviceId: DEVICE_ID,
        saHz: SA_HZ,
        detectedHz: 0,
        swara: '--',
        cents: 0,
        status: 'SILENT',
        timestamp: Date.now(),
      };
    }

    onPitch && onPitch(payload);

    if (lastVoiced && voiced && elapsed - lastFeedbackAt >= FEEDBACK_EVERY_MS && noteClock > 800) {
      lastFeedbackAt = elapsed;
      const fullFeedback = feedbackFor(lastVoiced);
      onFeedback &&
        onFeedback({
          ...lastVoiced,
          oledTip: oledTipFrom(fullFeedback),
          fullFeedback,
          timestamp: Date.now(),
        });
    }
  };

  return {
    start() {
      if (timer) return;
      startNote();
      timer = setInterval(tick, TICK_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
