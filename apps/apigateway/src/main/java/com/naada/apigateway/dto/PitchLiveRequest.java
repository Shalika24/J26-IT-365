package com.naada.apigateway.dto;

public record PitchLiveRequest(
    String deviceId,
    double saHz,
    double detectedHz,
    String swara,
    int cents,
    String status,
    int noiseFloor
) {}
