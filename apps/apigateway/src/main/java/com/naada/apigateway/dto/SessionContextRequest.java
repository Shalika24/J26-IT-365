package com.naada.apigateway.dto;

public record SessionContextRequest(
    String deviceId,
    String instrument,
    String songTitle
) {}
