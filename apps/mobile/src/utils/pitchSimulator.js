/**
 * Demo-mode pitch simulator.
 *
 * Emits payloads shaped identically to the upgraded Spring Boot SSE events so the UI
 * can be exercised with the ESP32-S3 unplugged:
 *   - pitch-live  every 200 ms (same cadence as the firmware)
 *   - ai-feedback every ~9 s   (structured multi-instrument coaching as if Button 2 was pressed)
 */

const DEVICE_ID = 'esp32-naada-01';
const SA_HZ = 261.63;
const TICK_MS = 200;
const NOTE_MS = 2600;
const GAP_MS = 600;
const FEEDBACK_EVERY_MS = 9000;
const FIRST_FEEDBACK_MS = 3500;

// Just-intonation ratios aligned with ESP32-S3 swara labels
const SCALE = [
  { swara: 'Sa', ratio: 1 },
  { swara: 'Ri2', ratio: 9 / 8 },
  { swara: 'Ga2', ratio: 5 / 4 },
  { swara: 'Ma1', ratio: 4 / 3 },
  { swara: 'Pa', ratio: 3 / 2 },
  { swara: 'Da2', ratio: 5 / 3 },
  { swara: 'Ni2', ratio: 15 / 8 },
  { swara: 'Sa', ratio: 2 },
];

const rand = (min, max) => min + Math.random() * (max - min);

function statusOf(cents) {
  if (cents < -10) return 'FLAT';
  if (cents > 10) return 'SHARP';
  return 'IN_TUNE';
}

function sanitizeOled(text) {
  const clean = String(text || '')
    .replace(/["']/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > 35 ? clean.slice(0, 35).trim() : clean;
}

function feedbackFor({ swara, cents, status }, instrument = 'VOCAL') {
  const abs = Math.abs(cents);
  const inst = String(instrument || 'VOCAL').toUpperCase();

  if (inst === 'VIOLIN') {
    if (status === 'FLAT') {
      return {
        oledTip: sanitizeOled(`Slide ${swara} finger 1mm to bridge`),
        detailedCoaching: `On violin (Sa=${SA_HZ.toFixed(1)} Hz), your ${swara} is ${abs} cents flat. Micro-slide your stopping finger 1mm toward the bridge and keep steady mid-bow pressure.`,
        nextExercise: `Bow Sa-${swara}-Pa slowly for 4 beats each, nudging ${swara} toward the bridge until green.`,
      };
    }
    if (status === 'SHARP') {
      return {
        oledTip: sanitizeOled(`Slide ${swara} finger 1mm to nut`),
        detailedCoaching: `On violin (Sa=${SA_HZ.toFixed(1)} Hz), your ${swara} is ${abs} cents sharp. Slide the finger 1mm toward the nut, relax excess bow pressure, and check finger spacing.`,
        nextExercise: `Hold Sa-${swara}-Pa slowly for 4 beats with even mid-bow strokes.`,
      };
    }
    return {
      oledTip: sanitizeOled(`${swara} locked! Even bow speed`),
      detailedCoaching: `Clean violin intonation on ${swara} within ${abs} cents of target. Keep consistent bow contact point and light left-hand fingers to sustain this stability.`,
      nextExercise: `Sustain Sa-${swara}-Pa-Sa for 4 slow beats each with smooth string crossings.`,
    };
  }

  if (inst === 'GUITAR') {
    if (status === 'FLAT') {
      return {
        oledTip: sanitizeOled('Check tuning & press behind fret'),
        detailedCoaching: `On guitar (Sa=${SA_HZ.toFixed(1)} Hz), your ${swara} reads ${abs} cents flat. Verify open-string tuning first and seat your fingertip cleanly just behind the fret wire.`,
        nextExercise: `Verify tuning to Sa, then play Sa-${swara}-Pa cleanly behind each fret for 4 beats.`,
      };
    }
    if (status === 'SHARP') {
      return {
        oledTip: sanitizeOled(`Ease grip; dont bend ${swara} sharp`),
        detailedCoaching: `On guitar (Sa=${SA_HZ.toFixed(1)} Hz), your ${swara} is ${abs} cents sharp. Ease fretting pressure behind the fret wire so you avoid bending the string sharp.`,
        nextExercise: `Fret ${swara} lightly just behind the fret wire and pluck softly for 4 beats.`,
      };
    }
    return {
      oledTip: sanitizeOled(`${swara} in tune! Clean fret attack`),
      detailedCoaching: `Spot-on guitar pitch on ${swara} within ${abs} cents. Keep that light touch behind the fret wire with steady picking attack.`,
      nextExercise: `Play Sa -> Ri2 -> ${swara} -> Pa cleanly at 4 beats per swara.`,
    };
  }

  // VOCAL
  if (status === 'FLAT') {
    return {
      oledTip: sanitizeOled(`Lift palate & support ${swara}`),
      detailedCoaching: `In vocals (Sa=${SA_HZ.toFixed(1)} Hz), your ${swara} is ${abs} cents flat. Engage diaphragmatic breath support, lift the soft palate for brighter resonance, and hear the note from slightly above.`,
      nextExercise: `Take a low rib-expanding breath and hold Sa -> ${swara} for 4 steady beats.`,
    };
  }
  if (status === 'SHARP') {
    return {
      oledTip: sanitizeOled(`Relax jaw; settle ${swara} down`),
      detailedCoaching: `In vocals (Sa=${SA_HZ.toFixed(1)} Hz), your ${swara} is drifting ${abs} cents sharp. Release jaw and throat tension and let steady breath anchor you back onto the Sa drone.`,
      nextExercise: `Hold Sa-${swara}-Pa slowly for 4 beats each with a relaxed jaw.`,
    };
  }
  return {
    oledTip: sanitizeOled(`${swara} in tune! Hold steady Sa`),
    detailedCoaching: `Centered vocal intonation on ${swara} within ${abs} cents of target. Hold for four even beats to lock this resonance into muscle memory.`,
    nextExercise: `Glide smoothly Sa-${swara}-Pa-Sa for 4 beats per swara without scooping.`,
  };
}

export function createPitchSimulator({ onPitch, onFeedback, getInstrument }) {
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
      const instrument = typeof getInstrument === 'function' ? getInstrument() : 'VOCAL';
      const structured = feedbackFor(lastVoiced, instrument);
      onFeedback &&
        onFeedback({
          ...lastVoiced,
          oledTip: structured.oledTip,
          detailedCoaching: structured.detailedCoaching,
          fullFeedback: structured.detailedCoaching,
          nextExercise: structured.nextExercise,
          instrument,
          mode: 'LIVE_FEEDBACK',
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
