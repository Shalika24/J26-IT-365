package com.naada.apigateway.controller;

import com.naada.apigateway.dto.CoachAskRequest;
import com.naada.apigateway.dto.CoachAskResponse;
import com.naada.apigateway.dto.SongKnowledgeEntry;
import com.naada.apigateway.service.NaadaCoachService;
import com.naada.apigateway.service.SongKnowledgeService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * Interactive Naada AI Coach Q&A endpoints for the React Native app and web clients.
 */
@RestController
@RequestMapping("/api/v1/coach")
public class CoachController {

    private final NaadaCoachService naadaCoachService;
    private final SongKnowledgeService songKnowledgeService;

    public CoachController(
            NaadaCoachService naadaCoachService,
            SongKnowledgeService songKnowledgeService) {
        this.naadaCoachService = naadaCoachService;
        this.songKnowledgeService = songKnowledgeService;
    }

    /**
     * POST /api/v1/coach/ask
     * Enriches free-text student questions (SONG_MEANING or PLAY_QA) with the rolling
     * 5-second pitch window, active Sa, verified song context, and recent coaching history.
     */
    @PostMapping("/ask")
    public ResponseEntity<CoachAskResponse> ask(@RequestBody CoachAskRequest request) {
        CoachAskResponse response = naadaCoachService.askCoach(request);
        return ResponseEntity.ok(response);
    }

    /**
     * GET /api/v1/coach/songs
     * Lists the verified songs currently loaded in the song knowledge base.
     */
    @GetMapping("/songs")
    public ResponseEntity<List<SongKnowledgeEntry>> listVerifiedSongs() {
        return ResponseEntity.ok(songKnowledgeService.getAllSongs());
    }
}
