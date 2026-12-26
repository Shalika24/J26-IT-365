package com.naada.apigateway.dto;

public record CoachAskResponse(
    String oledTip,
    String detailedCoaching,
    String nextExercise,
    String instrument,
    String mode,
    String songTitle,
    String matchedSongTitle,
    Float saHz,
    PitchWindowSummary pitchSummary,
    long timestamp
) {}
