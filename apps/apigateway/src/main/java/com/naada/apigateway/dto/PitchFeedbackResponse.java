package com.naada.apigateway.dto;

public record PitchFeedbackResponse(
    String deviceId,
    Float saHz,
    Float detectedHz,
    String swara,
    Integer cents,
    String status,
    String oledTip,
    String detailedCoaching,
    String nextExercise,
    String fullFeedback,
    String instrument,
    String mode,
    String songTitle,
    String trend,
    long timestamp
) {}
