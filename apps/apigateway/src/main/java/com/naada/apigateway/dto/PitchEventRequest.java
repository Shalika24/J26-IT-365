package com.naada.apigateway.dto;

public record PitchEventRequest(
    String deviceId,
    Float saHz,
    Float detectedHz,
    String swara,
    Integer cents,
    String status
) {}
