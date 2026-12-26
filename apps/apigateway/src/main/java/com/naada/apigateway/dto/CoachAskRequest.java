package com.naada.apigateway.dto;

public record CoachAskRequest(
    String mode,
    String instrument,
    String songTitle,
    String userQuestion,
    String deviceId
) {}
