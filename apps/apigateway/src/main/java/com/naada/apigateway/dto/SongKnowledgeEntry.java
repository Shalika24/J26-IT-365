package com.naada.apigateway.dto;

import java.util.List;

public record SongKnowledgeEntry(
    String id,
    String title,
    List<String> aliases,
    String artist,
    String ragaOrScale,
    String taal,
    Double defaultSaHz,
    List<String> keySwaras,
    String meaningSummary,
    List<String> commonMistakes
) {}
