package com.naada.apigateway.dto;

public record PitchLiveRequest(
    String deviceId,
    Float saHz,
    Float detectedHz,
    String swara,
    Integer cents,
    String status,
    Integer noiseFloor
) {}
