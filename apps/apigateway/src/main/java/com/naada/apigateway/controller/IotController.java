package com.naada.apigateway.controller;

import com.naada.apigateway.dto.PitchEventRequest;
import com.naada.apigateway.dto.PitchFeedbackResponse;
import com.naada.apigateway.dto.PitchLiveRequest;
import com.naada.apigateway.dto.SessionContextRequest;
import com.naada.apigateway.dto.SessionContextResponse;
import com.naada.apigateway.service.NaadaCoachService;
import com.naada.apigateway.service.PitchContextService;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;

@RestController
@RequestMapping("/api/v1/iot")
public class IotController {

    private final PitchContextService pitchContextService;
    private final NaadaCoachService naadaCoachService;

    // Thread-safe list to hold all active SSE connections (connected browsers/mobile apps)
    private final CopyOnWriteArrayList<SseEmitter> emitters = new CopyOnWriteArrayList<>();

    public IotController(
            PitchContextService pitchContextService,
            NaadaCoachService naadaCoachService) {
        this.pitchContextService = pitchContextService;
        this.naadaCoachService = naadaCoachService;
    }

    /**
     * 1. GET /api/v1/iot/stream
     * Clients connect here to receive real-time SSE updates.
     */
    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream() {
        SseEmitter emitter = new SseEmitter(0L); // 0L means no timeout
        emitters.add(emitter);

        emitter.onCompletion(() -> emitters.remove(emitter));
        emitter.onTimeout(() -> emitters.remove(emitter));
        emitter.onError((e) -> emitters.remove(emitter));

        try {
            emitter.send(SseEmitter.event()
                .name("connected")
                .data(Map.of(
                    "message", "Connected to Naada IoT pitch stream",
                    "timestamp", System.currentTimeMillis()
                )));
        } catch (Exception e) {
            emitters.remove(emitter);
        }

        return emitter;
    }

    /**
     * 2. POST /api/v1/iot/pitch-live
     * Lightweight telemetry endpoint for the ESP32-S3 to send ~200-250ms rapid pitch updates.
     * Feeds the rolling 5-second pitch window buffer and broadcasts asynchronously.
     */
    @PostMapping("/pitch-live")
    public ResponseEntity<Void> receiveLivePitch(@RequestBody PitchLiveRequest req) {
        pitchContextService.recordLivePitch(req);
        CompletableFuture.runAsync(() -> broadcast("pitch-live", req));
        return ResponseEntity.ok().build();
    }

    /**
     * 3. POST /api/v1/iot/session-context
     * Sets the active practice instrument (VOCAL | VIOLIN | GUITAR) and optional songTitle.
     */
    @PostMapping("/session-context")
    public ResponseEntity<SessionContextResponse> updateSessionContext(@RequestBody SessionContextRequest req) {
        SessionContextResponse updated = pitchContextService.updateSessionContext(req);
        CompletableFuture.runAsync(() -> broadcast("session-context", updated));
        return ResponseEntity.ok(updated);
    }

    /**
     * 3b. GET /api/v1/iot/session-context
     * Returns the current active instrument and song context for a device (defaults to VOCAL).
     */
    @GetMapping("/session-context")
    public ResponseEntity<SessionContextResponse> getSessionContext(
            @RequestParam(required = false) String deviceId) {
        return ResponseEntity.ok(pitchContextService.getSessionContext(deviceId));
    }

    /**
     * 4. POST /api/v1/iot/pitch-feedback
     * Backward-compatible ESP32-S3 Button 2 endpoint: enriches with rolling 5s pitch window,
     * active instrument/song context, and recent history; broadcasts structured feedback on "ai-feedback".
     */
    @PostMapping("/pitch-feedback")
    public ResponseEntity<PitchFeedbackResponse> receivePitchEvent(@RequestBody PitchEventRequest req) {
        PitchFeedbackResponse response = naadaCoachService.generatePitchFeedback(req);

        // Broadcast structured coaching payload over the canonical ai-feedback SSE event
        CompletableFuture.runAsync(() -> broadcast("ai-feedback", response));

        return ResponseEntity.ok(response);
    }

    /**
     * Helper method to broadcast events to all connected SSE clients.
     */
    private void broadcast(String eventName, Object data) {
        for (SseEmitter emitter : emitters) {
            try {
                emitter.send(SseEmitter.event()
                    .name(eventName)
                    .data(data));
            } catch (Exception e) {
                emitters.remove(emitter);
            }
        }
    }
}
