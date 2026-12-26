package com.naada.apigateway.dto;

public record SessionContextResponse(
    String deviceId,
    String instrument,
    String songTitle,
    long updatedAt
) {}
