"""Unit tests for the upgraded multi-instrument Naada AI Coach & Verified Song RAG."""

import sys
from pathlib import Path

import pytest

NLU_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(NLU_DIR))

from coach_engine import (  # noqa: E402
    COACH_SYSTEM_PROMPT,
    SongKnowledgeRetriever,
    generate_structured_coach_response,
    sanitize_oled_tip,
)


@pytest.fixture
def retriever():
    return SongKnowledgeRetriever(NLU_DIR / "data" / "song_knowledge_base.json")


def test_knowledge_base_has_10_verified_songs(retriever):
    assert len(retriever.songs) >= 10
    required_keys = {
        "title",
        "artist",
        "ragaOrScale",
        "defaultSaHz",
        "keySwaras",
        "meaningSummary",
        "commonMistakes",
    }
    for entry in retriever.songs:
        assert required_keys.issubset(entry.keys())


def test_fuzzy_retriever_matches_ninda_nena_rathriye(retriever):
    hit = retriever.retrieve(song_title="Ninda Nena Rathriye")
    assert hit is not None
    assert hit["title"] == "Ninda Nena Rathriye"
    assert "Amaradeva" in hit["artist"]

    sinhala_hit = retriever.retrieve(user_question="නින්ද නේන රාත්‍රියේ තේරුම මොකක්ද?")
    assert sinhala_hit is not None
    assert sinhala_hit["title"] == "Ninda Nena Rathriye"


def test_anti_hallucination_unknown_song(retriever):
    resp = generate_structured_coach_response(
        retriever=retriever,
        mode="SONG_MEANING",
        instrument="VOCAL",
        song_title="Completely Fictional Song 9999",
        user_question="What is the meaning of Completely Fictional Song 9999?",
    )
    assert resp["matchedSong"] is None
    assert "knowledge base" in resp["detailedCoaching"].lower()
    assert len(resp["oledTip"]) <= 35
    assert '"' not in resp["oledTip"]


def test_violin_sharp_pedagogy_and_oled_contract(retriever):
    resp = generate_structured_coach_response(
        retriever=retriever,
        mode="LIVE_FEEDBACK",
        instrument="VIOLIN",
        song_title="Ninda Nena Rathriye",
        sa_hz=261.63,
        pitch_summary={
            "latestSwara": "Ga2",
            "latestCents": 18,
            "latestStatus": "SHARP",
            "trend": "DRIFTING_SHARP",
            "avgCents": 17.5,
            "jitterStdDev": 3.2,
            "heldDurationSec": 2.4,
            "recentSwaras": ["Sa", "Ri2", "Ga2"],
        },
    )
    assert "nut" in resp["detailedCoaching"].lower()
    assert "Ga2" in resp["detailedCoaching"]
    assert "+18" in resp["detailedCoaching"]
    assert len(resp["oledTip"]) <= 35
    assert resp["oledTip"].isascii()
    assert '"' not in resp["oledTip"] and "'" not in resp["oledTip"]
    assert len(resp["nextExercise"]) > 10


def test_guitar_fret_guide_and_pedagogy(retriever):
    resp = generate_structured_coach_response(
        retriever=retriever,
        mode="PLAY_QA",
        instrument="GUITAR",
        song_title="Raga Yaman",
        user_question="Fret/finger guide for Sa-Pa",
        sa_hz=261.63,
    )
    assert "tuning" in resp["detailedCoaching"].lower()
    assert "fret" in resp["detailedCoaching"].lower()
    assert len(resp["oledTip"]) <= 35


def test_sanitize_oled_tip_enforces_ascii_and_length():
    dirty = 'Slide "Ga2" finger — 1mm toward nut for better pitch stability now!'
    cleaned = sanitize_oled_tip(dirty)
    assert len(cleaned) <= 35
    assert cleaned.isascii()
    assert '"' not in cleaned
    assert "'" not in cleaned
    assert "TRUST HARDWARE TELEMETRY" in COACH_SYSTEM_PROMPT
