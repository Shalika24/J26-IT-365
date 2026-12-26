"""
Multi-instrument, song-aware AI Coach engine for Naada NLU.

Implements:
  - Verified Song & Raga RAG store loader and fuzzy retriever (song_knowledge_base.json)
  - Upgraded coaching system prompt (hardware telemetry trust, instrument-specific
    pedagogy for VOCAL / VIOLIN / GUITAR, anti-hallucination on song meanings, strict JSON)
  - Structured response generator returning { oledTip, detailedCoaching, nextExercise }
    where oledTip is strictly <= 35 plain-ASCII characters with no quotes.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

from rapidfuzz import fuzz

from entity_extractor import normalize

OLED_MAX_LEN = 35
DEFAULT_SA_HZ = 261.63

SWARA_SEMITONES: dict[str, int] = {
    "Sa": 0,
    "Ri1": 1,
    "Ri2": 2,
    "Ga1": 3,
    "Ga2": 4,
    "Ga3": 4,
    "Ma1": 5,
    "Ma2": 6,
    "Pa": 7,
    "Da1": 8,
    "Da2": 9,
    "Ni1": 10,
    "Ni2": 11,
    "Ni3": 11,
}

COACH_SYSTEM_PROMPT = (
    "You are Naada AI Coach, an expert multi-instrument Sinhala & Indian classical music tutor.\n"
    "Follow these strict rules without exception:\n"
    "1. TRUST HARDWARE TELEMETRY: Never contradict saHz, swara, detectedHz, cents, or trend from the ESP32-S3.\n"
    "2. INSTRUMENT-SPECIFIC PEDAGOGY:\n"
    "   - VOCAL: breath support, jaw relaxation, resonance, and Sa anchoring.\n"
    "   - VIOLIN: fingerboard micro-adjustments (toward nut = flatter, toward bridge = sharper), finger spacing, bow pressure.\n"
    "   - GUITAR: verify string tuning first, finger placement behind the fret wire, avoid accidental string bends, and semitone/fret mapping relative to Sa.\n"
    "3. NO HALLUCINATIONS ON SONG MEANINGS: Answer song meaning and Raga questions strictly from retrieved context. "
    "If a song is not in the knowledge base, state that clearly instead of inventing lyrics or meanings.\n"
    "4. STRICT JSON OUTPUT: Always return {\"oledTip\", \"detailedCoaching\", \"nextExercise\"} "
    "where oledTip is max 35 plain-ASCII characters with no quotes."
)


def sanitize_oled_tip(raw: Optional[str]) -> str:
    """Enforce plain-ASCII, no-quote, max 35-char contract for the ESP32-S3 OLED."""
    if not raw or not str(raw).strip():
        return "Hold steady & anchor on Sa"
    s = str(raw)
    s = (
        s.replace("\u2013", "-")
        .replace("\u2014", "-")
        .replace("\u2018", " ")
        .replace("\u2019", " ")
        .replace("\u201c", " ")
        .replace("\u201d", " ")
        .replace('"', "")
        .replace("'", "")
    )
    s = re.sub(r"[^\x20-\x7E]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return "Hold steady & anchor on Sa"
    if len(s) <= OLED_MAX_LEN:
        return s
    cut = s[:OLED_MAX_LEN].strip()
    last_space = cut.rfind(" ")
    if last_space >= 20:
        cut = cut[:last_space].strip()
    return cut


class SongKnowledgeRetriever:
    """Lightweight fuzzy retriever over curated song_knowledge_base.json."""

    def __init__(self, kb_path: Path):
        self.kb_path = kb_path
        self.songs: list[dict[str, Any]] = []
        if kb_path.exists():
            self.songs = json.loads(kb_path.read_text(encoding="utf-8"))
        self._index: list[tuple[str, dict[str, Any]]] = []
        for entry in self.songs:
            candidates = [entry.get("title", "")] + list(entry.get("aliases", []))
            for cand in candidates:
                norm = normalize(str(cand))
                if len(norm) >= 3:
                    self._index.append((norm, entry))

    def retrieve(
        self,
        song_title: Optional[str] = None,
        user_question: Optional[str] = None,
        cutoff: float = 76.0,
    ) -> Optional[dict[str, Any]]:
        """Return the best matching verified song entry, or None if below cutoff."""
        if song_title and song_title.strip():
            hit = self._match_text(song_title, cutoff=72.0, exact_first=True)
            if hit is not None:
                return hit
            if user_question and user_question.strip():
                return self._match_text(user_question, cutoff=82.0, exact_first=False)
            return None

        if user_question and user_question.strip():
            return self._match_text(user_question, cutoff=cutoff, exact_first=False)
        return None

    def _match_text(
        self, raw_text: str, cutoff: float, exact_first: bool
    ) -> Optional[dict[str, Any]]:
        q = normalize(raw_text)
        if len(q) < 3:
            return None

        best_entry: Optional[dict[str, Any]] = None
        best_score = 0.0

        for norm_cand, entry in self._index:
            if q == norm_cand:
                return entry
            if len(norm_cand) >= 4 and (norm_cand in q or (exact_first and q in norm_cand)):
                score = 96.0 + min(4.0, len(norm_cand) / 50.0)
            else:
                if exact_first:
                    score = max(
                        float(fuzz.ratio(q, norm_cand)),
                        float(fuzz.token_set_ratio(q, norm_cand)) * 0.92,
                    )
                else:
                    # Slide words to avoid false positives on unrelated long sentences
                    words = q.split()
                    cand_len = len(norm_cand.split())
                    score = 0.0
                    min_w = max(1, cand_len - 1)
                    max_w = min(len(words), cand_len + 1)
                    for w in range(min_w, max_w + 1):
                        for i in range(len(words) - w + 1):
                            window = " ".join(words[i : i + w])
                            if len(window) < 4:
                                continue
                            s = float(fuzz.ratio(window, norm_cand))
                            if s > score:
                                score = s
            if score > best_score:
                best_score = score
                best_entry = entry

        return best_entry if best_score >= cutoff else None


def normalize_instrument(instrument: Optional[str]) -> str:
    if not instrument:
        return "VOCAL"
    u = str(instrument).strip().upper()
    if u in ("VOCAL", "VOCALS", "VOICE", "SINGING"):
        return "VOCAL"
    if u in ("VIOLIN", "GUITAR"):
        return u
    return "VOCAL"


def normalize_mode(mode: Optional[str], user_question: Optional[str]) -> str:
    if mode:
        u = str(mode).strip().upper()
        if u in ("LIVE_FEEDBACK", "SONG_MEANING", "PLAY_QA"):
            return u
    q = (user_question or "").lower()
    if any(k in q for k in ("meaning", "about this song", "lyrics meaning", "තේරුම")):
        return "SONG_MEANING"
    return "PLAY_QA"


def _default_exercise(instrument: str, swara: str, song: Optional[dict[str, Any]]) -> str:
    note = swara if swara and swara != "--" else "Ga2"
    if song and song.get("keySwaras") and len(song["keySwaras"]) >= 3:
        phrase = "-".join(song["keySwaras"][:3])
        if instrument == "VIOLIN":
            return f"Bow {phrase} slowly (4 beats each), checking left-hand finger spacing."
        if instrument == "GUITAR":
            return f"Play {phrase} cleanly just behind each fret wire for 4 beats per swara."
        return f"Sing {phrase} slowly on Aa for 4 beats each anchored to your Sa drone."
    if instrument == "VIOLIN":
        return f"Hold Sa-{note}-Pa slowly for 4 beats each with steady mid-bow pressure."
    if instrument == "GUITAR":
        return f"Verify open-string tuning, then play Sa-{note}-Pa cleanly behind each fret."
    return f"Hold Sa-{note}-Pa slowly for 4 beats each with diaphragmatic breath support."


def generate_structured_coach_response(
    retriever: SongKnowledgeRetriever,
    mode: Optional[str] = None,
    instrument: Optional[str] = None,
    song_title: Optional[str] = None,
    user_question: Optional[str] = None,
    sa_hz: Optional[float] = None,
    pitch_summary: Optional[dict[str, Any]] = None,
    song_context: Optional[dict[str, Any]] = None,
    recent_history: Optional[list[str]] = None,
) -> dict[str, Any]:
    """Generate strict structured JSON coaching adhering to all Naada pedagogy & RAG rules."""
    inst = normalize_instrument(instrument)
    resolved_mode = normalize_mode(mode, user_question)
    history = recent_history or []
    summary = pitch_summary or {}

    matched_song = song_context if isinstance(song_context, dict) and song_context.get("title") else None
    if matched_song is None:
        matched_song = retriever.retrieve(song_title=song_title, user_question=user_question)

    effective_sa = (
        float(sa_hz)
        if sa_hz and float(sa_hz) > 0
        else float(summary.get("latestSaHz") or (matched_song.get("defaultSaHz") if matched_song else DEFAULT_SA_HZ))
    )

    swara = str(summary.get("latestSwara") or "Sa")
    if swara == "--" or not swara.strip():
        swara = "Sa"
    cents_raw = summary.get("latestCents")
    avg_cents = float(summary.get("avgCents") or 0.0)
    cents = int(cents_raw) if cents_raw is not None else int(round(avg_cents))
    jitter = float(summary.get("jitterStdDev") or 0.0)
    held_sec = float(summary.get("heldDurationSec") or 0.0)
    trend = str(summary.get("trend") or ("DRIFTING_SHARP" if cents > 10 else "DRIFTING_FLAT" if cents < -10 else "STABLE"))
    status = str(summary.get("latestStatus") or ("SHARP" if cents > 10 else "FLAT" if cents < -10 else "IN_TUNE")).upper()

    # ── Mode 1: Verified SONG_MEANING (Zero Hallucination) ────────
    if resolved_mode == "SONG_MEANING":
        if matched_song is None:
            requested = song_title or "that song"
            return {
                "oledTip": sanitize_oled_tip("Song not in verified KB yet"),
                "detailedCoaching": (
                    f"I do not have \"{requested}\" in the verified Naada song knowledge base yet, "
                    "so I will not invent lyrics or meanings. Try asking about one of the verified pieces "
                    "such as Ninda Nena Rathriye, Maha Wessaka, Galana Gangaki Jeewithe, Sulan Kapolle, "
                    "Raga Yaman, Raga Bhupali, or Raga Bhairav."
                ),
                "nextExercise": _default_exercise(inst, "Sa", None),
                "matchedSong": None,
                "systemPrompt": COACH_SYSTEM_PROMPT,
            }

        key_swaras = ", ".join(matched_song.get("keySwaras", []))
        mistakes = matched_song.get("commonMistakes") or []
        mistake_note = f" Common mistake to avoid: {mistakes[0]}" if mistakes else ""
        taal = matched_song.get("taal", "Classical")
        detail = (
            f"{matched_song['title']} by {matched_song['artist']} — {matched_song['meaningSummary']} "
            f"Raga/Scale: {matched_song['ragaOrScale']} (Taal: {taal}, Key Swaras: {key_swaras}, "
            f"Practice Sa: {effective_sa:.1f} Hz).{mistake_note}"
        )
        short_raga = matched_song["ragaOrScale"].split("(")[0].strip()
        return {
            "oledTip": sanitize_oled_tip(f"{matched_song['title']}: {short_raga}"),
            "detailedCoaching": detail,
            "nextExercise": _default_exercise(inst, matched_song.get("keySwaras", ["Sa"])[0], matched_song),
            "matchedSong": matched_song.get("title"),
            "systemPrompt": COACH_SYSTEM_PROMPT,
        }

    # ── Mode 2: Fret / Fingerboard Guide Q&A ──────────────────────
    q_lower = (user_question or "").lower()
    if any(k in q_lower for k in ("fret", "finger", "sa-pa", "sa–pa", "guide")):
        swaras = (matched_song.get("keySwaras") if matched_song else None) or ["Sa", "Ri2", "Ga2", "Ma1", "Pa"]
        if inst == "GUITAR":
            mapping = ", ".join(f"{s}=+{SWARA_SEMITONES.get(s, 0)}f" for s in swaras)
            return {
                "oledTip": sanitize_oled_tip("Sa=0f Ri2=+2 Ga2=+4 Pa=+7 frets"),
                "detailedCoaching": (
                    f"Guitar Sa-Pa guide at Sa={effective_sa:.1f} Hz: verify open-string tuning first, "
                    f"then map swaras by semitone/fret offsets from Sa ({mapping}; Pa is +7 frets on the same string "
                    "or +2 frets on the next higher string). Place your fingertip right behind the fret wire and avoid accidental bends."
                ),
                "nextExercise": "Play Sa (+0) -> Ri2 (+2) -> Ga2 (+4) -> Pa (+7) slowly on one string within +/-10c.",
                "matchedSong": matched_song.get("title") if matched_song else None,
                "systemPrompt": COACH_SYSTEM_PROMPT,
            }
        if inst == "VIOLIN":
            return {
                "oledTip": sanitize_oled_tip("Nut=flatter Bridge=sharper Sa-Pa"),
                "detailedCoaching": (
                    f"Violin fingerboard guide at Sa={effective_sa:.1f} Hz: anchor Sa cleanly, place 1st finger "
                    "a whole step up for Ri2 (+2), 2nd finger high for Ga2 (+4), tucked tight for Ma1 (+5), and "
                    "4th finger or next open string for Pa (+7). Slide toward the nut to flatten and toward the bridge to sharpen."
                ),
                "nextExercise": "Bow Sa -> Ga2 -> Pa slowly for 4 beats per note using steady mid-bow weight.",
                "matchedSong": matched_song.get("title") if matched_song else None,
                "systemPrompt": COACH_SYSTEM_PROMPT,
            }
        return {
            "oledTip": sanitize_oled_tip("Anchor Sa drone then pure 3:2 Pa"),
            "detailedCoaching": (
                f"Vocal Sa-Pa guide at Sa={effective_sa:.1f} Hz: settle onto the Sa drone with a relaxed jaw, "
                "engage steady diaphragmatic breath support, lift the soft palate gently for Ri2 and Ga2, "
                "and step cleanly onto pure Pa (3:2 ratio) without scooping."
            ),
            "nextExercise": "Sing Sa (4 beats) -> Pa (4 beats) -> Sa (4 beats) on Aa keeping jitter below 8c.",
            "matchedSong": matched_song.get("title") if matched_song else None,
            "systemPrompt": COACH_SYSTEM_PROMPT,
        }

    # ── Mode 3: Telemetry-Anchored Multi-Instrument Pitch Coaching ─
    variation = len(history) % 3
    trend_text = {
        "DRIFTING_SHARP": f"drifting sharp (avg {avg_cents:+.1f}c, jitter {jitter:.1f}c)",
        "DRIFTING_FLAT": f"drifting flat (avg {avg_cents:+.1f}c, jitter {jitter:.1f}c)",
        "OSCILLATING": f"oscillating (jitter {jitter:.1f}c, avg {avg_cents:+.1f}c)",
    }.get(trend, f"steady (avg {avg_cents:+.1f}c, jitter {jitter:.1f}c)")

    song_suffix = ""
    if matched_song:
        phrase = "-".join(matched_song.get("keySwaras", ["Sa", "Ri2", "Ga2"])[:3])
        song_suffix = f" In {matched_song['title']} ({matched_song['ragaOrScale']}), keep {phrase} centered."

    if inst == "VIOLIN":
        if status == "SHARP" or trend == "DRIFTING_SHARP":
            oled = f"Slide {swara} finger 1mm to nut"
            detail = (
                f"On violin (Sa={effective_sa:.1f} Hz), your {swara} is {cents:+d} cents sharp and {trend_text}. "
                f"Slide your stopping finger ~1mm toward the nut to flatten the pitch, relax bow pressure near the bridge, "
                f"and verify finger spacing.{song_suffix}"
            )
            drill = (
                f"Bow Sa-{swara}-Pa slowly for 4 beats each, nudging {swara} 1mm toward the nut until centered."
                if variation != 1
                else f"Play detached mid-bow strokes on Sa then {swara}, releasing left-hand squeeze."
            )
        elif status == "FLAT" or trend == "DRIFTING_FLAT":
            oled = f"Slide {swara} finger 1mm to bridge"
            detail = (
                f"On violin (Sa={effective_sa:.1f} Hz), your {swara} is {cents:+d} cents flat and {trend_text}. "
                f"Micro-slide your fingertip ~1mm toward the bridge to raise the pitch and keep steady bow speed.{song_suffix}"
            )
            drill = f"Hold Sa-{swara}-Pa for 4 slow beats each, extending {swara} slightly toward the bridge."
        elif trend == "OSCILLATING":
            oled = "Steady bow & freeze left finger"
            detail = (
                f"On violin (Sa={effective_sa:.1f} Hz), your {swara} is {trend_text} over {held_sec:.1f}s. "
                f"Stop vibrato, keep your fingertip planted firmly on one spot, and hold a fixed bow contact point.{song_suffix}"
            )
            drill = f"Bow straight-tone {swara} for 4 counts with zero vibrato, targeting jitter under 6 cents."
        else:
            oled = f"{swara} locked! Even bow speed"
            detail = (
                f"Accurate violin intonation on {swara} ({cents:+d} cents, {trend_text} at Sa={effective_sa:.1f} Hz). "
                f"Maintain even bow pressure from frog to tip to preserve this centered tone.{song_suffix}"
            )
            drill = f"Sustain Sa-{swara}-Pa-Sa for 4 beats each with clean string crossings."

    elif inst == "GUITAR":
        semi = SWARA_SEMITONES.get(swara, 0)
        if status == "SHARP" or trend == "DRIFTING_SHARP":
            oled = f"Ease grip; dont bend {swara} sharp"
            detail = (
                f"On guitar (Sa={effective_sa:.1f} Hz), your {swara} (+{semi} frets from Sa) is {cents:+d} cents sharp and {trend_text}. "
                f"Verify open-string tuning first, then lighten finger pressure just behind the fret wire so you do not bend the string sharp.{song_suffix}"
            )
            drill = (
                f"Fret {swara} (Sa +{semi} frets) with minimal pressure just behind the fret wire for 4 beats."
                if variation != 1
                else f"Check open string tuning, then play Sa (+0) -> {swara} (+{semi}) -> Pa (+7) without side-pull."
            )
        elif status == "FLAT" or trend == "DRIFTING_FLAT":
            oled = "Check tuning & press behind fret"
            detail = (
                f"On guitar (Sa={effective_sa:.1f} Hz), your {swara} (+{semi} frets from Sa) is {cents:+d} cents flat and {trend_text}. "
                f"Check open-string tuning first and seat your fingertip cleanly right behind the fret wire.{song_suffix}"
            )
            drill = f"Retune to Sa={effective_sa:.1f} Hz, then play Sa (+0) -> {swara} (+{semi}) -> Pa (+7) slowly."
        elif trend == "OSCILLATING":
            oled = "Steady pick; avoid string bend"
            detail = (
                f"On guitar (Sa={effective_sa:.1f} Hz), your {swara} (+{semi} frets from Sa) is {trend_text}. "
                f"Pluck softly so the attack does not pull sharp, and keep your fretting finger still behind the fret wire.{song_suffix}"
            )
            drill = f"Pluck {swara} gently with a rest stroke and hold steady for 4 beats."
        else:
            oled = f"{swara} in tune! Clean fret attack"
            detail = (
                f"Clean guitar intonation on {swara} (+{semi} frets from Sa={effective_sa:.1f} Hz, {cents:+d} cents, {trend_text}). "
                f"Keep your light touch just behind each fret wire.{song_suffix}"
            )
            drill = f"Walk slowly Sa (+0) -> Ri2 (+2) -> {swara} (+{semi}) -> Pa (+7) for 4 beats each."

    else:  # VOCAL
        if status == "SHARP" or trend == "DRIFTING_SHARP":
            oled = f"Relax jaw; settle {swara} down"
            detail = (
                f"In vocals (Sa={effective_sa:.1f} Hz), your {swara} is {cents:+d} cents sharp and {trend_text}. "
                f"Release jaw and throat tension, ease breath push, and anchor smoothly back onto your Sa drone.{song_suffix}"
            )
            drill = (
                f"Hold Sa-{swara}-Pa slowly for 4 beats each with a relaxed jaw and open resonance."
                if variation != 1
                else f"Hum Sa softly to release throat grip, then open to Aa on {swara} for 4 beats."
            )
        elif status == "FLAT" or trend == "DRIFTING_FLAT":
            oled = f"Lift palate & support {swara}"
            detail = (
                f"In vocals (Sa={effective_sa:.1f} Hz), your {swara} is {cents:+d} cents flat and {trend_text}. "
                f"Engage diaphragmatic breath support, lift your soft palate for bright forward resonance, and land cleanly on pitch.{song_suffix}"
            )
            drill = f"Breathe low into the ribs and sustain Sa -> {swara} for 4 even beats without sagging at the end."
        elif trend == "OSCILLATING":
            oled = f"Steady breath; straight {swara}"
            detail = (
                f"In vocals (Sa={effective_sa:.1f} Hz), your {swara} is {trend_text} over {held_sec:.1f}s. "
                f"Steady your diaphragmatic airflow and practice a calm straight-tone hold locked to the Sa drone.{song_suffix}"
            )
            drill = f"Hold straight-tone {swara} on Mmm then Aa for 4 beats keeping jitter under 7 cents."
        else:
            oled = f"{swara} in tune! Hold steady Sa"
            detail = (
                f"Centered vocal intonation on {swara} ({cents:+d} cents, {trend_text} at Sa={effective_sa:.1f} Hz). "
                f"Your breath support and Sa anchoring are balanced — carry this ease into your next phrase.{song_suffix}"
            )
            drill = f"Hold Sa-{swara}-Pa slowly for 4 beats each without scooping transitions."

    return {
        "oledTip": sanitize_oled_tip(oled),
        "detailedCoaching": detail,
        "nextExercise": drill,
        "matchedSong": matched_song.get("title") if matched_song else None,
        "systemPrompt": COACH_SYSTEM_PROMPT,
    }
