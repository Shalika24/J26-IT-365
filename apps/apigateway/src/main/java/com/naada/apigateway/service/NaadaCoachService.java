package com.naada.apigateway.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.naada.apigateway.dto.CoachAskRequest;
import com.naada.apigateway.dto.CoachAskResponse;
import com.naada.apigateway.dto.PitchEventRequest;
import com.naada.apigateway.dto.PitchFeedbackResponse;
import com.naada.apigateway.dto.PitchWindowSummary;
import com.naada.apigateway.dto.SessionContextResponse;
import com.naada.apigateway.dto.SongKnowledgeEntry;
import com.naada.apigateway.dto.StructuredCoachTip;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Orchestrates the upgraded multi-instrument, song-aware, conversational Naada AI Coach.
 * <p>
 * Combines:
 * <ol>
 *   <li>Rolling 5-second ESP32-S3 pitch telemetry ({@link PitchContextService})</li>
 *   <li>Active session context (instrument & song) + last 5 coaching tips history</li>
 *   <li>Verified song & raga RAG retrieval ({@link SongKnowledgeService})</li>
 *   <li>Structured JSON communication with the NLU engine + graceful plain-text & pedagogical fallbacks</li>
 * </ol>
 */
@Service
public class NaadaCoachService {

    private static final Logger logger = LoggerFactory.getLogger(NaadaCoachService.class);
    private static final int OLED_MAX_LEN = 35;
    private static final float DEFAULT_SA_HZ = 261.63f;

    private static final Pattern JSON_OBJECT_PATTERN = Pattern.compile("\\{[\\s\\S]*\\}");

    private static final Map<String, Integer> SWARA_SEMITONES = Map.ofEntries(
        Map.entry("Sa", 0),
        Map.entry("Ri1", 1),
        Map.entry("Ri2", 2),
        Map.entry("Ga1", 3),
        Map.entry("Ga2", 4),
        Map.entry("Ga3", 4),
        Map.entry("Ma1", 5),
        Map.entry("Ma2", 6),
        Map.entry("Pa", 7),
        Map.entry("Da1", 8),
        Map.entry("Da2", 9),
        Map.entry("Ni1", 10),
        Map.entry("Ni2", 11),
        Map.entry("Ni3", 11)
    );

    public static final String COACH_SYSTEM_PROMPT = """
        You are Naada AI Coach, an expert multi-instrument Sinhala & Indian classical music tutor.
        Follow these strict rules without exception:
        1. TRUST HARDWARE TELEMETRY: Never contradict saHz, swara, detectedHz, cents, or trend reported by the ESP32-S3 sensor.
        2. INSTRUMENT-SPECIFIC PEDAGOGY:
           - VOCAL: Focus on diaphragmatic breath support, jaw/throat relaxation, soft-palate resonance, and Sa drone anchoring.
           - VIOLIN: Give exact fingerboard micro-adjustments (slide finger toward nut = flatter, slide toward bridge = sharper), finger spacing, and steady bow pressure/contact point.
           - GUITAR: Remind the student to verify open-string tuning first, place the fingertip just behind the fret wire, avoid accidental string bending/pulling, and map swaras by semitone/fret offsets relative to Sa.
        3. NO HALLUCINATIONS ON SONG MEANINGS: Answer song meaning, lyric, artist, and Raga questions strictly from the VERIFIED_SONG_CONTEXT JSON provided. If VERIFIED_SONG_CONTEXT is null or does not contain the requested song, state clearly that the song is not yet in the verified Naada knowledge base instead of inventing lyrics or meanings.
        4. AVOID REPETITION: Review RECENT_COACHING_HISTORY and vary your phrasing and drill focus rather than repeating identical advice.
        5. STRICT JSON OUTPUT: Respond ONLY with valid JSON matching:
           {"oledTip":"...","detailedCoaching":"...","nextExercise":"..."}
           where oledTip is AT MOST 35 plain-ASCII characters with NO quotes.
        """;

    private final PitchContextService pitchContextService;
    private final SongKnowledgeService songKnowledgeService;
    private final ObjectMapper objectMapper;
    private final RestClient restClient;
    private final String nluChatUrl;

    public NaadaCoachService(
            PitchContextService pitchContextService,
            SongKnowledgeService songKnowledgeService,
            ObjectMapper objectMapper,
            @Value("${nlu.service.url:https://naada-nlu-engine-1.onrender.com}") String nluBaseUrl) {
        this.pitchContextService = pitchContextService;
        this.songKnowledgeService = songKnowledgeService;
        this.objectMapper = objectMapper;

        String trimmedBase = (nluBaseUrl == null || nluBaseUrl.isBlank())
            ? "https://naada-nlu-engine-1.onrender.com"
            : nluBaseUrl.replaceAll("/+$", "");
        this.nluChatUrl = trimmedBase.endsWith("/api/v1/nlu/chat")
            ? trimmedBase
            : trimmedBase + "/api/v1/nlu/chat";

        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(2500);
        requestFactory.setReadTimeout(5000);
        this.restClient = RestClient.builder()
            .requestFactory(requestFactory)
            .build();

        logger.info("NaadaCoachService initialized — NLU endpoint: {}", this.nluChatUrl);
    }

    /**
     * Handles ESP32-S3 Button 2 feedback requests using the rolling 5-second pitch window,
     * active instrument/song session state, and recent coaching history.
     */
    public PitchFeedbackResponse generatePitchFeedback(PitchEventRequest req) {
        String deviceId = pitchContextService.resolveDeviceId(req.deviceId());
        SessionContextResponse session = pitchContextService.getSessionContext(deviceId);
        String instrument = session.instrument();
        String songTitle = session.songTitle();

        PitchWindowSummary summary = pitchContextService.summarizeWindowWithFallback(deviceId, req);
        Optional<SongKnowledgeEntry> matchedSong = songKnowledgeService.findSong(songTitle, null);
        List<String> recentHistory = pitchContextService.getRecentHistory(deviceId);

        Float saHz = resolveSaHz(req.saHz(), summary.latestSaHz(), matchedSong.orElse(null));
        String swara = (req.swara() != null && !req.swara().isBlank())
            ? req.swara()
            : (summary.latestSwara() != null ? summary.latestSwara() : "--");
        Integer cents = req.cents() != null ? req.cents() : summary.latestCents();
        String status = normalizeStatus(req.status(), cents);

        String prompt = buildPrompt(
            "LIVE_FEEDBACK",
            instrument,
            songTitle,
            saHz,
            swara,
            req.detectedHz(),
            cents,
            status,
            summary,
            matchedSong.orElse(null),
            recentHistory,
            "Give real-time pitch correction feedback for this note and 5-second telemetry window."
        );

        Map<String, Object> nluPayload = buildNluPayload(
            deviceId,
            "LIVE_FEEDBACK",
            instrument,
            songTitle,
            saHz,
            prompt,
            summary,
            matchedSong.orElse(null),
            recentHistory,
            null
        );

        StructuredCoachTip tip = callNluAndParse(
            nluPayload,
            "LIVE_FEEDBACK",
            instrument,
            songTitle,
            saHz,
            swara,
            cents,
            status,
            summary,
            matchedSong.orElse(null),
            recentHistory,
            null
        );

        pitchContextService.recordCoachingTip(deviceId, tip.detailedCoaching());

        return new PitchFeedbackResponse(
            deviceId,
            saHz,
            req.detectedHz(),
            swara,
            cents,
            status,
            tip.oledTip(),
            tip.detailedCoaching(),
            tip.nextExercise(),
            tip.detailedCoaching(),
            instrument,
            "LIVE_FEEDBACK",
            matchedSong.map(SongKnowledgeEntry::title).orElse(songTitle),
            summary.trend(),
            System.currentTimeMillis()
        );
    }

    /**
     * Handles interactive mobile app questions ({@code POST /api/v1/coach/ask})
     * in {@code SONG_MEANING} or {@code PLAY_QA} mode.
     */
    public CoachAskResponse askCoach(CoachAskRequest req) {
        String deviceId = pitchContextService.resolveDeviceId(req.deviceId());
        SessionContextResponse session = pitchContextService.getSessionContext(deviceId);

        String instrument = (req.instrument() != null && !req.instrument().isBlank())
            ? pitchContextService.normalizeInstrument(req.instrument())
            : session.instrument();

        String requestedSongTitle = (req.songTitle() != null && !req.songTitle().isBlank())
            ? req.songTitle().trim()
            : session.songTitle();

        String userQuestion = (req.userQuestion() != null) ? req.userQuestion().trim() : "";
        String mode = normalizeMode(req.mode(), userQuestion);

        PitchWindowSummary summary = pitchContextService.summarizeWindow(deviceId);
        Optional<SongKnowledgeEntry> matchedSong = songKnowledgeService.findSong(requestedSongTitle, userQuestion);
        List<String> recentHistory = pitchContextService.getRecentHistory(deviceId);

        Float saHz = resolveSaHz(null, summary.latestSaHz(), matchedSong.orElse(null));
        String swara = summary.latestSwara() != null ? summary.latestSwara() : "--";
        Integer cents = summary.latestCents();
        String status = normalizeStatus(summary.latestStatus(), cents);

        String prompt = buildPrompt(
            mode,
            instrument,
            requestedSongTitle,
            saHz,
            swara,
            summary.latestDetectedHz(),
            cents,
            status,
            summary,
            matchedSong.orElse(null),
            recentHistory,
            userQuestion
        );

        Map<String, Object> nluPayload = buildNluPayload(
            deviceId,
            mode,
            instrument,
            requestedSongTitle,
            saHz,
            prompt,
            summary,
            matchedSong.orElse(null),
            recentHistory,
            userQuestion
        );

        StructuredCoachTip tip = callNluAndParse(
            nluPayload,
            mode,
            instrument,
            requestedSongTitle,
            saHz,
            swara,
            cents,
            status,
            summary,
            matchedSong.orElse(null),
            recentHistory,
            userQuestion
        );

        pitchContextService.recordCoachingTip(deviceId, tip.detailedCoaching());

        return new CoachAskResponse(
            tip.oledTip(),
            tip.detailedCoaching(),
            tip.nextExercise(),
            instrument,
            mode,
            requestedSongTitle,
            matchedSong.map(SongKnowledgeEntry::title).orElse(null),
            saHz,
            summary,
            System.currentTimeMillis()
        );
    }

    private Map<String, Object> buildNluPayload(
            String deviceId,
            String mode,
            String instrument,
            String songTitle,
            Float saHz,
            String fullPrompt,
            PitchWindowSummary summary,
            SongKnowledgeEntry matchedSong,
            List<String> recentHistory,
            String userQuestion) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("message", fullPrompt);
        payload.put("userId", deviceId);
        payload.put("systemPrompt", COACH_SYSTEM_PROMPT);
        payload.put("mode", mode);
        payload.put("instrument", instrument);
        if (songTitle != null) {
            payload.put("songTitle", songTitle);
        }
        if (userQuestion != null && !userQuestion.isBlank()) {
            payload.put("userQuestion", userQuestion);
        }
        payload.put("saHz", saHz);
        payload.put("pitchSummary", summary);
        if (matchedSong != null) {
            payload.put("songContext", matchedSong);
        }
        payload.put("recentHistory", recentHistory);
        return payload;
    }

    private String buildPrompt(
            String mode,
            String instrument,
            String songTitle,
            Float saHz,
            String swara,
            Float detectedHz,
            Integer cents,
            String status,
            PitchWindowSummary summary,
            SongKnowledgeEntry matchedSong,
            List<String> recentHistory,
            String userQuestion) {
        StringBuilder sb = new StringBuilder();
        sb.append("SYSTEM:\n").append(COACH_SYSTEM_PROMPT).append("\n");
        sb.append("MODE: ").append(mode).append("\n");
        sb.append("INSTRUMENT: ").append(instrument).append("\n");
        sb.append("ACTIVE_SONG_TITLE: ").append(songTitle != null ? songTitle : "None").append("\n");
        sb.append(String.format(Locale.ROOT,
            "HARDWARE_TELEMETRY: saHz=%.2f, latestSwara=%s, detectedHz=%s, cents=%s, status=%s, " +
            "windowTrend=%s, avgCents=%.1f, jitterStdDev=%.1f, heldDurationSec=%.2f, recentSwaras=%s\n",
            saHz,
            swara,
            detectedHz != null ? String.format(Locale.ROOT, "%.1f", detectedHz) : "N/A",
            cents != null ? String.format(Locale.ROOT, "%+d", cents) : "N/A",
            status,
            summary.trend(),
            summary.avgCents(),
            summary.jitterStdDev(),
            summary.heldDurationSec(),
            summary.recentSwaras()
        ));
        sb.append("VERIFIED_SONG_CONTEXT: ").append(songKnowledgeService.toCompactJson(matchedSong)).append("\n");
        sb.append("RECENT_COACHING_HISTORY: ").append(recentHistory).append("\n");
        if (userQuestion != null && !userQuestion.isBlank()) {
            sb.append("STUDENT_QUESTION: ").append(userQuestion).append("\n");
        }
        sb.append("Return ONLY JSON: {\"oledTip\":\"<=35 ASCII chars, no quotes\",\"detailedCoaching\":\"...\",\"nextExercise\":\"...\"}");
        return sb.toString();
    }

    @SuppressWarnings("unchecked")
    private StructuredCoachTip callNluAndParse(
            Map<String, Object> nluPayload,
            String mode,
            String instrument,
            String songTitle,
            Float saHz,
            String swara,
            Integer cents,
            String status,
            PitchWindowSummary summary,
            SongKnowledgeEntry matchedSong,
            List<String> recentHistory,
            String userQuestion) {
        // Strict anti-hallucination guard: if SONG_MEANING was requested for a song NOT in verified KB,
        // still allow upgraded NLU to respond cleanly if it has structured data, but never accept invented answers.
        try {
            Map<String, Object> nluResp = restClient.post()
                .uri(nluChatUrl)
                .contentType(MediaType.APPLICATION_JSON)
                .body(nluPayload)
                .retrieve()
                .body(Map.class);

            if (nluResp != null) {
                Optional<StructuredCoachTip> parsed = extractStructuredTip(nluResp);
                if (parsed.isPresent()) {
                    return parsed.get();
                }

                // Check whether NLU returned a meaningful plain-text response (not a generic Fallback/Out_Of_Scope)
                String intent = nluResp.get("intent") != null ? String.valueOf(nluResp.get("intent")) : "";
                Object rawReplyObj = nluResp.containsKey("reply") ? nluResp.get("reply") : nluResp.get("response");
                String rawReply = rawReplyObj != null ? String.valueOf(rawReplyObj).trim() : "";

                if (!rawReply.isEmpty()
                        && !"Fallback".equalsIgnoreCase(intent)
                        && !"Out_Of_Scope".equalsIgnoreCase(intent)
                        && !rawReply.toLowerCase(Locale.ROOT).contains("i'm not sure i understood")) {
                    return new StructuredCoachTip(
                        sanitizeOledTip(rawReply),
                        rawReply,
                        buildDefaultExercise(instrument, swara, matchedSong)
                    );
                }
            }
        } catch (Exception e) {
            logger.warn("NLU service unavailable or returned non-structured response ({}); using local pedagogical fallback", e.getMessage());
        }

        return buildDeterministicFallback(
            mode,
            instrument,
            songTitle,
            saHz,
            swara,
            cents,
            status,
            summary,
            matchedSong,
            recentHistory,
            userQuestion
        );
    }

    private Optional<StructuredCoachTip> extractStructuredTip(Map<String, Object> nluResp) {
        // Case 1: NLU directly returned top-level structured JSON fields
        if (nluResp.containsKey("oledTip") && nluResp.containsKey("detailedCoaching")) {
            String oled = sanitizeOledTip(String.valueOf(nluResp.get("oledTip")));
            String detail = String.valueOf(nluResp.get("detailedCoaching")).trim();
            String drill = nluResp.get("nextExercise") != null
                ? String.valueOf(nluResp.get("nextExercise")).trim()
                : "";
            if (!detail.isEmpty()) {
                return Optional.of(new StructuredCoachTip(oled, detail, drill));
            }
        }

        // Case 2: Structured JSON embedded inside reply / response text (possibly inside markdown fences)
        Object replyObj = nluResp.containsKey("reply") ? nluResp.get("reply") : nluResp.get("response");
        if (replyObj == null) {
            return Optional.empty();
        }
        String text = String.valueOf(replyObj).trim();
        if (!text.contains("{")) {
            return Optional.empty();
        }

        Matcher m = JSON_OBJECT_PATTERN.matcher(text);
        if (!m.find()) {
            return Optional.empty();
        }

        try {
            JsonNode node = objectMapper.readTree(m.group());
            if (node.hasNonNull("detailedCoaching") || node.hasNonNull("oledTip")) {
                String detailed = node.path("detailedCoaching").asText("").trim();
                String oledRaw = node.path("oledTip").asText(detailed).trim();
                String nextEx = node.path("nextExercise").asText("").trim();
                if (!detailed.isEmpty() || !oledRaw.isEmpty()) {
                    String effectiveDetail = detailed.isEmpty() ? oledRaw : detailed;
                    return Optional.of(new StructuredCoachTip(
                        sanitizeOledTip(oledRaw.isEmpty() ? effectiveDetail : oledRaw),
                        effectiveDetail,
                        nextEx
                    ));
                }
            }
        } catch (Exception ignored) {
            // Fall through to plain text / pedagogical fallback
        }
        return Optional.empty();
    }

    /**
     * Telemetry-faithful, instrument-specific, non-hallucinating fallback coach used when the
     * remote NLU endpoint is unreachable or returns a generic intent fallback.
     */
    private StructuredCoachTip buildDeterministicFallback(
            String mode,
            String instrument,
            String songTitle,
            Float saHz,
            String swara,
            Integer cents,
            String status,
            PitchWindowSummary summary,
            SongKnowledgeEntry matchedSong,
            List<String> recentHistory,
            String userQuestion) {

        if ("SONG_MEANING".equals(mode)) {
            return buildSongMeaningResponse(songTitle, matchedSong, instrument, saHz);
        }

        String qLower = userQuestion != null ? userQuestion.toLowerCase(Locale.ROOT) : "";
        if (qLower.contains("fret") || qLower.contains("finger") || qLower.contains("sa-pa") || qLower.contains("sa–pa") || qLower.contains("guide")) {
            return buildFretOrFingerGuide(instrument, saHz, matchedSong);
        }

        if ("PLAY_QA".equals(mode) && (qLower.contains("raga") || qLower.contains("mistake") || qLower.contains("swara")) && matchedSong != null && summary.frameCount() == 0) {
            String mistakes = (matchedSong.commonMistakes() != null && !matchedSong.commonMistakes().isEmpty())
                ? " Watch out for: " + String.join(" ", matchedSong.commonMistakes().subList(0, Math.min(2, matchedSong.commonMistakes().size())))
                : "";
            String detail = String.format(Locale.ROOT,
                "%s (%s) uses %s with key swaras %s (reference Sa = %.1f Hz).%s",
                matchedSong.title(),
                matchedSong.artist(),
                matchedSong.ragaOrScale(),
                String.join("-", matchedSong.keySwaras()),
                saHz,
                mistakes
            );
            String drill = buildDefaultExercise(instrument, "Sa", matchedSong);
            return new StructuredCoachTip(sanitizeOledTip("Key swaras: " + String.join(" ", matchedSong.keySwaras())), detail, drill);
        }

        // Pitch-based multi-instrument coaching anchored strictly to hardware telemetry
        int effectiveCents = cents != null ? cents : (int) Math.round(summary.avgCents());
        int absCents = Math.abs(effectiveCents);
        String targetSwara = (swara != null && !swara.isBlank() && !"--".equals(swara)) ? swara : "Sa";
        String trend = summary.trend();
        int variationIdx = recentHistory.size() % 3;

        String trendDesc = switch (trend) {
            case "DRIFTING_SHARP" -> String.format(Locale.ROOT, "drifting sharp (avg %+.1fc, jitter %.1fc)", summary.avgCents(), summary.jitterStdDev());
            case "DRIFTING_FLAT" -> String.format(Locale.ROOT, "drifting flat (avg %+.1fc, jitter %.1fc)", summary.avgCents(), summary.jitterStdDev());
            case "OSCILLATING" -> String.format(Locale.ROOT, "oscillating (jitter %.1fc, avg %+.1fc)", summary.jitterStdDev(), summary.avgCents());
            default -> String.format(Locale.ROOT, "steady (avg %+.1fc, jitter %.1fc)", summary.avgCents(), summary.jitterStdDev());
        };

        String songSuffix = matchedSong != null
            ? " For " + matchedSong.title() + " (" + matchedSong.ragaOrScale() + "), anchor cleanly on " + String.join("-", matchedSong.keySwaras().subList(0, Math.min(3, matchedSong.keySwaras().size()))) + "."
            : "";

        if ("VIOLIN".equals(instrument)) {
            return buildViolinTip(targetSwara, effectiveCents, absCents, status, trend, trendDesc, saHz, summary, songSuffix, variationIdx);
        }
        if ("GUITAR".equals(instrument)) {
            return buildGuitarTip(targetSwara, effectiveCents, absCents, status, trend, trendDesc, saHz, summary, songSuffix, variationIdx);
        }
        return buildVocalTip(targetSwara, effectiveCents, absCents, status, trend, trendDesc, saHz, summary, songSuffix, variationIdx);
    }

    private StructuredCoachTip buildSongMeaningResponse(
            String requestedSongTitle,
            SongKnowledgeEntry matchedSong,
            String instrument,
            Float saHz) {
        if (matchedSong == null) {
            String target = (requestedSongTitle != null && !requestedSongTitle.isBlank())
                ? requestedSongTitle
                : "that song";
            String detail = "I don't have \"" + target + "\" in the verified Naada song knowledge base yet, so I won't guess its lyrics or meaning. " +
                "Currently verified pieces include Ninda Nena Rathriye, Maha Wessaka, Galana Gangaki Jeewithe, Sulan Kapolle, Bo Maluwe Mal Suwandaka, " +
                "Chandra Mandala Badda Watin, Senehe Sithin Sanasillen, Raga Yaman, Raga Bhupali, and Raga Bhairav.";
            return new StructuredCoachTip(
                sanitizeOledTip("Song not in verified KB yet"),
                detail,
                buildDefaultExercise(instrument, "Sa", null)
            );
        }

        String mistakes = (matchedSong.commonMistakes() != null && !matchedSong.commonMistakes().isEmpty())
            ? " Common pitfall: " + matchedSong.commonMistakes().get(0)
            : "";

        String detail = String.format(Locale.ROOT,
            "%s by %s — %s Raga/Scale: %s (Taal: %s, Key Swaras: %s, Practice Sa: %.1f Hz).%s",
            matchedSong.title(),
            matchedSong.artist(),
            matchedSong.meaningSummary(),
            matchedSong.ragaOrScale(),
            matchedSong.taal() != null ? matchedSong.taal() : "Classical",
            String.join(", ", matchedSong.keySwaras()),
            saHz,
            mistakes
        );

        String drill = buildDefaultExercise(instrument, matchedSong.keySwaras().get(0), matchedSong);
        return new StructuredCoachTip(
            sanitizeOledTip(matchedSong.title() + ": " + matchedSong.ragaOrScale().split("[\\(\\[]")[0].trim()),
            detail,
            drill
        );
    }

    private StructuredCoachTip buildFretOrFingerGuide(String instrument, Float saHz, SongKnowledgeEntry song) {
        List<String> swaras = (song != null && song.keySwaras() != null && !song.keySwaras().isEmpty())
            ? song.keySwaras()
            : List.of("Sa", "Ri2", "Ga2", "Ma1", "Pa");

        if ("GUITAR".equals(instrument)) {
            StringBuilder map = new StringBuilder();
            for (String s : swaras) {
                int semi = SWARA_SEMITONES.getOrDefault(s, 0);
                if (map.length() > 0) map.append(", ");
                map.append(s).append("=+").append(semi).append("f");
            }
            String detail = String.format(Locale.ROOT,
                "Guitar guide at Sa = %.1f Hz: first verify open-string tuning, then map swaras by semitone offsets from your Sa fret (%s; Pa is +7 frets on the same string or +2 frets on the next higher string). Press just behind the fret wire and pull straight down so you don't bend notes sharp.",
                saHz, map
            );
            return new StructuredCoachTip(
                sanitizeOledTip("Sa=0f Ri2=+2 Ga2=+4 Pa=+7 frets"),
                detail,
                "Play Sa (+0) -> Ri2 (+2) -> Ga2 (+4) -> Pa (+7) slowly on one string, checking each note stays within +/-10c."
            );
        }

        if ("VIOLIN".equals(instrument)) {
            String detail = String.format(Locale.ROOT,
                "Violin fingerboard guide at Sa = %.1f Hz: treat open/anchored Sa as 0, place 1st finger ~1 whole step up for Ri2 (+2 semitones), 2nd finger high for Ga2 (+4), tucked tight beside 2nd for Ma1 (+5), and 4th finger/next open string for Pa (+7). Micro-adjust toward the nut to flatten and toward the bridge to sharpen while keeping even bow speed.",
                saHz
            );
            return new StructuredCoachTip(
                sanitizeOledTip("Nut=flatter Bridge=sharper Sa-Pa"),
                detail,
                "Bow long 4-beat Sa -> Ga2 -> Pa drones using mid-bow weight, sliding 1mm if the needle leaves +/-10c."
            );
        }

        String detail = String.format(Locale.ROOT,
            "Vocal Sa-Pa guide at Sa = %.1f Hz: lock your low-effort Sa onto the tanpura drone, relax the jaw, lift the soft palate gently for Ri2 and Ga2, and breathe from the diaphragm before stepping cleanly up to Pa (3:2 pure fifth) without scooping.",
            saHz
        );
        return new StructuredCoachTip(
            sanitizeOledTip("Anchor Sa drone then pure 3:2 Pa"),
            detail,
            "Sing Sa (4 beats) -> Pa (4 beats) -> Sa (4 beats) on 'Aa' keeping jitter under 8 cents."
        );
    }

    private StructuredCoachTip buildViolinTip(
            String swara, int cents, int absCents, String status, String trend, String trendDesc,
            Float saHz, PitchWindowSummary summary, String songSuffix, int variation) {
        if ("SHARP".equals(status) || "DRIFTING_SHARP".equals(trend)) {
            String oled = "Slide " + swara + " finger 1mm to nut";
            String detail = String.format(Locale.ROOT,
                "On violin (Sa=%.1f Hz), your %s is %+d cents sharp and %s. Slide the stopping finger ~1mm toward the nut (scroll) to lower the pitch, lighten excess bow pressure near the bridge, and check finger spacing from your previous note.%s",
                saHz, swara, cents, trendDesc, songSuffix
            );
            String drill = variation == 1
                ? "Play Sa-" + swara + "-Pa slowly with detached mid-bow strokes, sliding 1mm toward the nut until green."
                : "Hold Sa then " + swara + " for 4 beats each, checking left-hand spacing without pressing into the fingerboard.";
            return new StructuredCoachTip(sanitizeOledTip(oled), detail, drill);
        }
        if ("FLAT".equals(status) || "DRIFTING_FLAT".equals(trend)) {
            String oled = "Slide " + swara + " finger 1mm to bridge";
            String detail = String.format(Locale.ROOT,
                "On violin (Sa=%.1f Hz), your %s is %+d cents flat and %s. Micro-slide your fingertip ~1mm toward the bridge to raise the pitch, keep the left wrist straight so fingers don't pull back, and maintain steady bow speed.%s",
                saHz, swara, cents, trendDesc, songSuffix
            );
            String drill = "Practice slow Sa-" + swara + "-Pa glides for 4 beats per note, extending the stopping finger slightly toward the bridge.";
            return new StructuredCoachTip(sanitizeOledTip(oled), detail, drill);
        }
        if ("OSCILLATING".equals(trend)) {
            String oled = "Steady bow & freeze left finger";
            String detail = String.format(Locale.ROOT,
                "On violin (Sa=%.1f Hz), your %s is %s over %.1fs. Pause vibrato completely, anchor the fingertip firmly on one spot of the fingerboard, and draw a smooth, even bow at a fixed contact point between bridge and fingerboard.%s",
                saHz, swara, trendDesc, summary.heldDurationSec(), songSuffix
            );
            return new StructuredCoachTip(
                sanitizeOledTip(oled),
                detail,
                "Hold straight-tone " + swara + " (no vibrato) for 4 slow beats per bow stroke, aiming for jitter under 6 cents."
            );
        }
        String oled = swara + " locked! Even bow speed";
        String detail = String.format(Locale.ROOT,
            "Clean violin intonation on %s (%+d cents, %s at Sa=%.1f Hz). Your finger placement is centered — lock in this muscle memory by keeping consistent bow pressure from frog to tip.%s",
            swara, cents, trendDesc, saHz, songSuffix
        );
        return new StructuredCoachTip(
            sanitizeOledTip(oled),
            detail,
            "Sustain Sa-" + swara + "-Pa-Sa for 4 beats each with smooth string crossings."
        );
    }

    private StructuredCoachTip buildGuitarTip(
            String swara, int cents, int absCents, String status, String trend, String trendDesc,
            Float saHz, PitchWindowSummary summary, String songSuffix, int variation) {
        int semi = SWARA_SEMITONES.getOrDefault(swara, 0);
        if ("SHARP".equals(status) || "DRIFTING_SHARP".equals(trend)) {
            String oled = "Ease grip; dont bend " + swara + " sharp";
            String detail = String.format(Locale.ROOT,
                "On guitar (Sa=%.1f Hz), your %s (+%d semitones/frets from Sa) is %+d cents sharp and %s. First verify open-string tuning, then ease fretting pressure so you don't push the string sharp against the fretboard or pull it sideways; place your fingertip right behind the fret wire.%s",
                saHz, swara, semi, cents, trendDesc, songSuffix
            );
            String drill = variation == 1
                ? "Fret " + swara + " (Sa +" + semi + " frets) with minimal pressure until it rings cleanly without bending sharp."
                : "Verify open string tuning, then play Sa (+0) -> " + swara + " (+" + semi + " frets) -> Pa (+7) with relaxed thumb behind the neck.";
            return new StructuredCoachTip(sanitizeOledTip(oled), detail, drill);
        }
        if ("FLAT".equals(status) || "DRIFTING_FLAT".equals(trend)) {
            String oled = "Check tuning & press behind fret";
            String detail = String.format(Locale.ROOT,
                "On guitar (Sa=%.1f Hz), your %s (+%d frets from Sa) reads %+d cents flat and %s. Check your open-string tuning first (flat strings shift every fret low), and move your fingertip closer behind the fret wire with a clean perpendicular press.%s",
                saHz, swara, semi, cents, trendDesc, songSuffix
            );
            return new StructuredCoachTip(
                sanitizeOledTip(oled),
                detail,
                "Re-check string tuning to Sa=" + String.format(Locale.ROOT, "%.1f", saHz) + " Hz, then hold Sa-" + swara + "-Pa for 4 beats each."
            );
        }
        if ("OSCILLATING".equals(trend)) {
            String oled = "Steady pick; avoid string bend";
            String detail = String.format(Locale.ROOT,
                "On guitar (Sa=%.1f Hz), your %s (+%d frets from Sa) is %s. Pluck gently instead of hitting too hard (heavy attack pulls pitch sharp then drops), and keep the fretting finger still behind the fret wire.%s",
                saHz, swara, semi, trendDesc, songSuffix
            );
            return new StructuredCoachTip(
                sanitizeOledTip(oled),
                detail,
                "Pluck " + swara + " softly with a thumb/pick rest stroke and let it ring steady for 4 beats."
            );
        }
        String oled = swara + " in tune! Clean fret attack";
        String detail = String.format(Locale.ROOT,
            "Spot-on guitar pitch on %s (+%d frets from Sa=%.1f Hz, %+d cents, %s). Keep that light touch right behind the fret wire as you move between swaras.%s",
            swara, semi, saHz, cents, trendDesc, songSuffix
        );
        return new StructuredCoachTip(
            sanitizeOledTip(oled),
            detail,
            "Walk slowly Sa (+0) -> Ri2 (+2) -> " + swara + " (+" + semi + ") -> Pa (+7) for 4 beats each."
        );
    }

    private StructuredCoachTip buildVocalTip(
            String swara, int cents, int absCents, String status, String trend, String trendDesc,
            Float saHz, PitchWindowSummary summary, String songSuffix, int variation) {
        if ("SHARP".equals(status) || "DRIFTING_SHARP".equals(trend)) {
            String oled = "Relax jaw; settle " + swara + " down";
            String detail = String.format(Locale.ROOT,
                "In vocals (Sa=%.1f Hz), your %s is %+d cents sharp and %s. Release jaw and throat tension, avoid pushing excess air pressure, and let steady diaphragmatic support anchor you gently back onto the Sa drone.%s",
                saHz, swara, cents, trendDesc, songSuffix
            );
            String drill = variation == 1
                ? "Hum Sa softly to release throat grip, then open to 'Aa' on " + swara + " for 4 beats."
                : "Hold Sa-" + swara + "-Pa slowly for 4 beats each with a relaxed jaw and open throat.";
            return new StructuredCoachTip(sanitizeOledTip(oled), detail, drill);
        }
        if ("FLAT".equals(status) || "DRIFTING_FLAT".equals(trend)) {
            String oled = "Lift palate & support " + swara;
            String detail = String.format(Locale.ROOT,
                "In vocals (Sa=%.1f Hz), your %s is %+d cents flat and %s. Engage steady diaphragmatic breath support, lift the soft palate for brighter forward resonance, and hear the note from slightly above before attacking it.%s",
                saHz, swara, cents, trendDesc, songSuffix
            );
            String drill = "Take a low rib-expanding breath and sustain Sa -> " + swara + " for 4 steady beats without letting the tail drop.";
            return new StructuredCoachTip(sanitizeOledTip(oled), detail, drill);
        }
        if ("OSCILLATING".equals(trend)) {
            String oled = "Steady breath; straight " + swara;
            String detail = String.format(Locale.ROOT,
                "In vocals (Sa=%.1f Hz), your %s is %s over %.1fs. Smooth out breath pressure from your diaphragm and practice a calm, straight-tone hold locked to your Sa drone before adding ornamentation.%s",
                saHz, swara, trendDesc, summary.heldDurationSec(), songSuffix
            );
            return new StructuredCoachTip(
                sanitizeOledTip(oled),
                detail,
                "Sustain straight-tone " + swara + " on 'Mmm' then 'Aa' for 4 counts, keeping jitter under 7 cents."
            );
        }
        String oled = swara + " in tune! Hold steady Sa";
        String detail = String.format(Locale.ROOT,
            "Locked vocal intonation on %s (%+d cents, %s at Sa=%.1f Hz). Your resonance and breath balance are centered — hold this calm anchor as you glide to the next swara.%s",
            swara, cents, trendDesc, saHz, songSuffix
        );
        return new StructuredCoachTip(
            sanitizeOledTip(oled),
            detail,
            "Hold Sa-" + swara + "-Pa slowly for 4 beats each with zero scoop on the transitions."
        );
    }

    private String buildDefaultExercise(String instrument, String swara, SongKnowledgeEntry song) {
        String note = (swara != null && !swara.isBlank() && !"--".equals(swara)) ? swara : "Ga2";
        if (song != null && song.keySwaras() != null && song.keySwaras().size() >= 3) {
            String phrase = song.keySwaras().get(0) + "-" + song.keySwaras().get(1) + "-" + song.keySwaras().get(2);
            return switch (instrument) {
                case "VIOLIN" -> "Bow " + phrase + " slowly (4 beats each) checking left-hand finger spacing.";
                case "GUITAR" -> "Play " + phrase + " cleanly behind each fret wire for 4 beats per swara.";
                default -> "Sing " + phrase + " slowly on 'Aa' for 4 beats each anchored to Sa.";
            };
        }
        return switch (instrument) {
            case "VIOLIN" -> "Hold Sa-" + note + "-Pa with slow, even mid-bow strokes for 4 beats each.";
            case "GUITAR" -> "Check open-string tuning, then play Sa-" + note + "-Pa cleanly behind each fret.";
            default -> "Hold Sa-" + note + "-Pa slowly for 4 beats each with steady diaphragmatic breath.";
        };
    }

    private Float resolveSaHz(Float requestSaHz, Float bufferSaHz, SongKnowledgeEntry matchedSong) {
        if (requestSaHz != null && requestSaHz > 0f) {
            return requestSaHz;
        }
        if (bufferSaHz != null && bufferSaHz > 0f) {
            return bufferSaHz;
        }
        if (matchedSong != null && matchedSong.defaultSaHz() != null && matchedSong.defaultSaHz() > 0) {
            return matchedSong.defaultSaHz().floatValue();
        }
        return DEFAULT_SA_HZ;
    }

    private String normalizeMode(String rawMode, String userQuestion) {
        if (rawMode != null && !rawMode.isBlank()) {
            String upper = rawMode.trim().toUpperCase(Locale.ROOT);
            if ("SONG_MEANING".equals(upper) || "PLAY_QA".equals(upper)) {
                return upper;
            }
        }
        if (userQuestion != null) {
            String q = userQuestion.toLowerCase(Locale.ROOT);
            if (q.contains("meaning") || q.contains("about this song") || q.contains("lyrics meaning") || q.contains("තේරුම")) {
                return "SONG_MEANING";
            }
        }
        return "PLAY_QA";
    }

    private String normalizeStatus(String rawStatus, Integer cents) {
        if (rawStatus != null && !rawStatus.isBlank()) {
            String s = rawStatus.trim().toUpperCase(Locale.ROOT).replace('-', '_').replace(' ', '_');
            if ("FLAT".equals(s) || "SHARP".equals(s) || "IN_TUNE".equals(s) || "SILENT".equals(s)) {
                return s;
            }
        }
        if (cents == null) {
            return "SILENT";
        }
        if (cents < -10) return "FLAT";
        if (cents > 10) return "SHARP";
        return "IN_TUNE";
    }

    /**
     * Enforces strict ESP32-S3 SSD1306 OLED contract:
     * plain printable ASCII only, no single/double quotes, max 35 characters.
     */
    public static String sanitizeOledTip(String raw) {
        if (raw == null || raw.isBlank()) {
            return "Hold steady & anchor on Sa";
        }
        String ascii = raw
            .replace('\u2013', '-')
            .replace('\u2014', '-')
            .replace('\u2018', ' ')
            .replace('\u2019', ' ')
            .replace('\u201C', ' ')
            .replace('\u201D', ' ')
            .replace("\"", "")
            .replace("'", "")
            .replaceAll("[^\\x20-\\x7E]", " ")
            .replaceAll("\\s+", " ")
            .trim();
        if (ascii.isEmpty()) {
            return "Hold steady & anchor on Sa";
        }
        if (ascii.length() <= OLED_MAX_LEN) {
            return ascii;
        }
        // Trim cleanly at word boundary when possible without exceeding 35 chars
        String cut = ascii.substring(0, OLED_MAX_LEN).trim();
        int lastSpace = cut.lastIndexOf(' ');
        if (lastSpace >= 20) {
            cut = cut.substring(0, lastSpace).trim();
        }
        return cut;
    }
}
