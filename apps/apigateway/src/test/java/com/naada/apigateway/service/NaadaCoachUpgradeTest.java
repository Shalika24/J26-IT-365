package com.naada.apigateway.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.naada.apigateway.controller.CoachController;
import com.naada.apigateway.controller.IotController;
import com.naada.apigateway.dto.CoachAskRequest;
import com.naada.apigateway.dto.PitchEventRequest;
import com.naada.apigateway.dto.PitchLiveRequest;
import com.naada.apigateway.dto.PitchWindowSummary;
import com.naada.apigateway.dto.SessionContextRequest;
import com.naada.apigateway.dto.SongKnowledgeEntry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class NaadaCoachUpgradeTest {

    private ObjectMapper objectMapper;
    private PitchContextService pitchContextService;
    private SongKnowledgeService songKnowledgeService;
    private NaadaCoachService naadaCoachService;
    private MockMvc iotMockMvc;
    private MockMvc coachMockMvc;

    @BeforeEach
    void setUp() {
        objectMapper = new ObjectMapper();
        pitchContextService = new PitchContextService();
        songKnowledgeService = new SongKnowledgeService(objectMapper);
        // Point to an unreachable local port so deterministic fallback behavior is exercised cleanly
        naadaCoachService = new NaadaCoachService(
            pitchContextService,
            songKnowledgeService,
            objectMapper,
            "http://127.0.0.1:59998"
        );
        iotMockMvc = MockMvcBuilders.standaloneSetup(
            new IotController(pitchContextService, naadaCoachService)
        ).build();
        coachMockMvc = MockMvcBuilders.standaloneSetup(
            new CoachController(naadaCoachService, songKnowledgeService)
        ).build();
    }

    @Test
    void songKnowledgeBaseLoadsTenVerifiedSongsAndMatchesFuzzily() {
        List<SongKnowledgeEntry> all = songKnowledgeService.getAllSongs();
        assertTrue(all.size() >= 10, "Expected at least 10 verified songs");

        Optional<SongKnowledgeEntry> ninda = songKnowledgeService.findSong("Ninda Nena Rathriye", null);
        assertTrue(ninda.isPresent());
        assertEquals("Ninda Nena Rathriye", ninda.get().title());
        assertTrue(ninda.get().artist().contains("Amaradeva"));

        Optional<SongKnowledgeEntry> sinhala = songKnowledgeService.findSong(null, "නින්ද නේන රාත්‍රියේ තේරුම කුමක්ද?");
        assertTrue(sinhala.isPresent());
        assertEquals("Ninda Nena Rathriye", sinhala.get().title());

        Optional<SongKnowledgeEntry> unknown = songKnowledgeService.findSong("Nonexistent Mystery Ballad XYZ", null);
        assertTrue(unknown.isEmpty(), "Unknown songs must not hallucinate a match");
    }

    @Test
    void pitchContextServiceComputesRollingWindowTrendsAndCapsHistory() {
        String dev = "esp32-test-01";
        assertEquals("VOCAL", pitchContextService.getSessionContext(dev).instrument());

        int[] sharpDrift = {4, 8, 12, 18, 22, 26};
        for (int c : sharpDrift) {
            pitchContextService.recordLivePitch(new PitchLiveRequest(dev, 261.63f, 333.0f, "Ga2", c, "SHARP", 95));
        }
        PitchWindowSummary summary = pitchContextService.summarizeWindow(dev);
        assertEquals("DRIFTING_SHARP", summary.trend());
        assertEquals(15.0, summary.avgCents());
        assertEquals(List.of("Ga2"), summary.recentSwaras());
        assertTrue(summary.jitterStdDev() > 0.0);

        for (int i = 1; i <= 7; i++) {
            pitchContextService.recordCoachingTip(dev, "Tip #" + i);
        }
        List<String> history = pitchContextService.getRecentHistory(dev);
        assertEquals(5, history.size());
        assertEquals("Tip #3", history.get(0));
        assertEquals("Tip #7", history.get(4));
    }

    @Test
    void sessionContextAndViolinPitchFeedbackReturnStructuredPayload() throws Exception {
        SessionContextRequest ctxReq = new SessionContextRequest("esp32-naada-01", "VIOLIN", "Ninda Nena Rathriye");
        iotMockMvc.perform(post("/api/v1/iot/session-context")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(ctxReq)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.instrument").value("VIOLIN"))
            .andExpect(jsonPath("$.songTitle").value("Ninda Nena Rathriye"));

        PitchEventRequest pitchReq = new PitchEventRequest("esp32-naada-01", 261.63f, 333.1f, "Ga2", 18, "SHARP");
        String body = iotMockMvc.perform(post("/api/v1/iot/pitch-feedback")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(pitchReq)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.swara").value("Ga2"))
            .andExpect(jsonPath("$.status").value("SHARP"))
            .andExpect(jsonPath("$.instrument").value("VIOLIN"))
            .andExpect(jsonPath("$.mode").value("LIVE_FEEDBACK"))
            .andExpect(jsonPath("$.oledTip").isNotEmpty())
            .andExpect(jsonPath("$.detailedCoaching").isNotEmpty())
            .andExpect(jsonPath("$.nextExercise").isNotEmpty())
            .andReturn()
            .getResponse()
            .getContentAsString();

        var json = objectMapper.readTree(body);
        String oledTip = json.get("oledTip").asText();
        assertTrue(oledTip.length() <= 35, "oledTip must be <= 35 chars, got: " + oledTip);
        assertFalse(oledTip.contains("\"") || oledTip.contains("'"), "oledTip must have no quotes");
        assertTrue(json.get("detailedCoaching").asText().toLowerCase().contains("nut"));
    }

    @Test
    void coachAskHandlesVerifiedSongMeaningAndAntiHallucination() throws Exception {
        CoachAskRequest verifiedReq = new CoachAskRequest(
            "SONG_MEANING", "VIOLIN", "Ninda Nena Rathriye", "What is the meaning of this song?", "esp32-naada-01"
        );
        coachMockMvc.perform(post("/api/v1/coach/ask")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(verifiedReq)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.mode").value("SONG_MEANING"))
            .andExpect(jsonPath("$.instrument").value("VIOLIN"))
            .andExpect(jsonPath("$.matchedSongTitle").value("Ninda Nena Rathriye"))
            .andExpect(jsonPath("$.oledTip").isNotEmpty())
            .andExpect(jsonPath("$.detailedCoaching").value(org.hamcrest.Matchers.containsString("Amaradeva")))
            .andExpect(jsonPath("$.nextExercise").isNotEmpty());

        CoachAskRequest unknownReq = new CoachAskRequest(
            "SONG_MEANING", "VOCAL", "Imaginary Song 404", "Explain Imaginary Song 404", "esp32-naada-01"
        );
        coachMockMvc.perform(post("/api/v1/coach/ask")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(unknownReq)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.matchedSongTitle").doesNotExist())
            .andExpect(jsonPath("$.detailedCoaching").value(org.hamcrest.Matchers.containsString("knowledge base")));
    }
}
