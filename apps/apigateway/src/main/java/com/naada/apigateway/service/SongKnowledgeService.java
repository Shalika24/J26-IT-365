package com.naada.apigateway.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.naada.apigateway.dto.SongKnowledgeEntry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Loads the curated, verified song & raga knowledge base ({@code song_knowledge_base.json})
 * and provides lightweight fuzzy title/keyword retrieval so the AI Coach never hallucinates
 * song meanings or raga details.
 */
@Service
public class SongKnowledgeService {

    private static final Logger logger = LoggerFactory.getLogger(SongKnowledgeService.class);
    private static final Pattern NON_WORD = Pattern.compile("[^\\p{L}\\p{Nd}\\u0D80-\\u0DFF\\s]");
    private static final Pattern MULTI_SPACE = Pattern.compile("\\s+");
    private static final Set<String> STOP_WORDS = Set.of(
        "the", "of", "a", "an", "is", "are", "what", "tell", "me", "about", "meaning",
        "song", "this", "that", "explain", "describe", "lyrics", "raga", "scale",
        "how", "to", "play", "sing", "practice", "in", "for", "my", "please", "can", "you"
    );

    private final List<SongKnowledgeEntry> songs;
    private final ObjectMapper objectMapper;

    public SongKnowledgeService(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
        this.songs = loadKnowledgeBase();
    }

    private List<SongKnowledgeEntry> loadKnowledgeBase() {
        ClassPathResource resource = new ClassPathResource("song_knowledge_base.json");
        try (InputStream in = resource.getInputStream()) {
            List<SongKnowledgeEntry> loaded = objectMapper.readValue(
                in,
                new TypeReference<List<SongKnowledgeEntry>>() {}
            );
            logger.info("Loaded {} verified entries from song_knowledge_base.json", loaded.size());
            return Collections.unmodifiableList(loaded);
        } catch (IOException e) {
            logger.error("Failed to load song_knowledge_base.json: {}", e.getMessage());
            return Collections.emptyList();
        }
    }

    public List<SongKnowledgeEntry> getAllSongs() {
        return songs;
    }

    /**
     * Attempts to retrieve a verified song matching the explicit {@code songTitle}
     * first, or falling back to fuzzy matching against {@code userQuestion}.
     * Returns {@link Optional#empty()} when no song clears the confidence threshold
     * so callers avoid hallucinating unverified songs.
     */
    public Optional<SongKnowledgeEntry> findSong(String songTitle, String userQuestion) {
        if (songTitle != null && !songTitle.isBlank()) {
            Optional<SongKnowledgeEntry> byTitle = matchQuery(songTitle, 0.72);
            if (byTitle.isPresent()) {
                return byTitle;
            }
            // If an explicit song title was provided and didn't match, do not silently
            // substitute a different song unless the user explicitly named another song in userQuestion.
            if (userQuestion != null && !userQuestion.isBlank()) {
                return matchInsideFreeText(userQuestion, 0.80);
            }
            return Optional.empty();
        }

        if (userQuestion != null && !userQuestion.isBlank()) {
            return matchInsideFreeText(userQuestion, 0.76);
        }
        return Optional.empty();
    }

    public String toCompactJson(SongKnowledgeEntry entry) {
        if (entry == null) {
            return "null";
        }
        try {
            return objectMapper.writeValueAsString(entry);
        } catch (Exception e) {
            return "{\"title\":\"" + entry.title() + "\",\"artist\":\"" + entry.artist() + "\"}";
        }
    }

    private Optional<SongKnowledgeEntry> matchQuery(String rawQuery, double threshold) {
        String query = normalize(rawQuery);
        if (query.length() < 3) {
            return Optional.empty();
        }

        SongKnowledgeEntry bestEntry = null;
        double bestScore = 0.0;

        for (SongKnowledgeEntry entry : songs) {
            double score = scoreEntryAgainstQuery(entry, query);
            if (score > bestScore) {
                bestScore = score;
                bestEntry = entry;
            }
        }

        return (bestEntry != null && bestScore >= threshold)
            ? Optional.of(bestEntry)
            : Optional.empty();
    }

    private Optional<SongKnowledgeEntry> matchInsideFreeText(String rawText, double threshold) {
        String text = normalize(rawText);
        if (text.length() < 3) {
            return Optional.empty();
        }

        SongKnowledgeEntry bestEntry = null;
        double bestScore = 0.0;

        for (SongKnowledgeEntry entry : songs) {
            for (String candidate : candidateNames(entry)) {
                String normCand = normalize(candidate);
                if (normCand.length() < 4) {
                    continue;
                }
                if (text.equals(normCand) || text.contains(normCand)) {
                    double boost = 0.96 + Math.min(0.04, normCand.length() / 200.0);
                    if (boost > bestScore) {
                        bestScore = boost;
                        bestEntry = entry;
                    }
                    continue;
                }
                // Check sliding windows over words for typo-tolerant matching inside a full sentence
                double windowScore = bestWindowSimilarity(text, normCand);
                if (windowScore > bestScore) {
                    bestScore = windowScore;
                    bestEntry = entry;
                }
            }
        }

        return (bestEntry != null && bestScore >= threshold)
            ? Optional.of(bestEntry)
            : Optional.empty();
    }

    private double scoreEntryAgainstQuery(SongKnowledgeEntry entry, String normQuery) {
        double best = 0.0;
        for (String candidate : candidateNames(entry)) {
            String normCand = normalize(candidate);
            if (normCand.isEmpty()) {
                continue;
            }
            if (normQuery.equals(normCand)) {
                return 1.0;
            }
            if (normCand.contains(normQuery) && normQuery.length() >= 4) {
                best = Math.max(best, 0.88 + 0.10 * ((double) normQuery.length() / normCand.length()));
            } else if (normQuery.contains(normCand) && normCand.length() >= 4) {
                best = Math.max(best, 0.88 + 0.10 * ((double) normCand.length() / normQuery.length()));
            } else {
                double lev = levenshteinSimilarity(normQuery, normCand);
                double tok = tokenOverlapSimilarity(normQuery, normCand);
                best = Math.max(best, Math.max(lev, tok));
            }
        }
        return best;
    }

    private List<String> candidateNames(SongKnowledgeEntry entry) {
        List<String> names = new ArrayList<>();
        if (entry.title() != null) {
            names.add(entry.title());
        }
        if (entry.aliases() != null) {
            names.addAll(entry.aliases());
        }
        return names;
    }

    private double bestWindowSimilarity(String text, String candidate) {
        String[] textTokens = text.split(" ");
        String[] candTokens = candidate.split(" ");
        int candLen = candTokens.length;
        if (textTokens.length == 0 || candLen == 0) {
            return 0.0;
        }

        double best = tokenOverlapSimilarity(text, candidate);
        int minWin = Math.max(1, candLen - 1);
        int maxWin = Math.min(textTokens.length, candLen + 1);
        for (int w = minWin; w <= maxWin; w++) {
            for (int i = 0; i <= textTokens.length - w; i++) {
                String slice = String.join(" ", Arrays.copyOfRange(textTokens, i, i + w));
                if (slice.length() < 4) {
                    continue;
                }
                double sim = levenshteinSimilarity(slice, candidate);
                if (sim > best) {
                    best = sim;
                }
            }
        }
        return best;
    }

    private double tokenOverlapSimilarity(String a, String b) {
        Set<String> setA = significantTokens(a);
        Set<String> setB = significantTokens(b);
        if (setA.isEmpty() || setB.isEmpty()) {
            return 0.0;
        }
        int matches = 0;
        for (String tokB : setB) {
            if (setA.contains(tokB)) {
                matches++;
            } else {
                for (String tokA : setA) {
                    if (tokA.length() >= 4 && tokB.length() >= 4 && levenshteinSimilarity(tokA, tokB) >= 0.82) {
                        matches++;
                        break;
                    }
                }
            }
        }
        // Require a high fraction of the candidate song's meaningful tokens to match
        double recall = (double) matches / setB.size();
        double precision = (double) matches / setA.size();
        if (matches == 0) {
            return 0.0;
        }
        return (2.0 * recall * precision) / (recall + precision) * 0.4 + recall * 0.6;
    }

    private Set<String> significantTokens(String text) {
        Set<String> out = new HashSet<>();
        for (String t : text.split(" ")) {
            if (t.length() >= 2 && !STOP_WORDS.contains(t)) {
                out.add(t);
            }
        }
        return out;
    }

    private double levenshteinSimilarity(String a, String b) {
        int maxLen = Math.max(a.length(), b.length());
        if (maxLen == 0) {
            return 1.0;
        }
        int dist = levenshteinDistance(a, b);
        return 1.0 - ((double) dist / maxLen);
    }

    private int levenshteinDistance(String a, String b) {
        int n = a.length();
        int m = b.length();
        int[] prev = new int[m + 1];
        int[] curr = new int[m + 1];
        for (int j = 0; j <= m; j++) {
            prev[j] = j;
        }
        for (int i = 1; i <= n; i++) {
            curr[0] = i;
            char ca = a.charAt(i - 1);
            for (int j = 1; j <= m; j++) {
                int cost = (ca == b.charAt(j - 1)) ? 0 : 1;
                curr[j] = Math.min(
                    Math.min(curr[j - 1] + 1, prev[j] + 1),
                    prev[j - 1] + cost
                );
            }
            int[] tmp = prev;
            prev = curr;
            curr = tmp;
        }
        return prev[m];
    }

    static String normalize(String input) {
        if (input == null) {
            return "";
        }
        String nfc = Normalizer.normalize(input, Normalizer.Form.NFC)
            .toLowerCase(Locale.ROOT)
            .replace("\u200d", "")
            .replace("\u200c", "");
        String cleaned = NON_WORD.matcher(nfc).replaceAll(" ");
        return MULTI_SPACE.matcher(cleaned).replaceAll(" ").trim();
    }
}
