package com.naada.apigateway.dto;

import java.util.List;

public record PitchWindowSummary(
    String deviceId,
    String trend,
    double avgCents,
    double jitterStdDev,
    double heldDurationSec,
    List<String> recentSwaras,
    Float latestSaHz,
    Float latestDetectedHz,
    String latestSwara,
    Integer latestCents,
    String latestStatus,
    int frameCount
) {}
