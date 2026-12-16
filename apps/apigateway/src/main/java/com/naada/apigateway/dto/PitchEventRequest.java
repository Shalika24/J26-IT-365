package com.naada.apigateway.dto;

public record PitchEventRequest(
    String deviceId,
    double saHz,
    double detectedHz,
    String swara,
    int cents,
    String status
) {}
