package com.naada.apigateway.controller;

import com.naada.apigateway.dto.PitchEventRequest;
import com.naada.apigateway.dto.PitchFeedbackResponse;
import com.naada.apigateway.dto.PitchLiveRequest;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestClient;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CompletableFuture;

@RestController
@RequestMapping("/api/v1/iot")
public class IotController {

    private static final String NLU_URL = "https://naada-nlu-engine-1.onrender.com/api/v1/nlu/chat";
    private final RestClient restClient;
    
    // Thread-safe list to hold all active SSE connections (connected browsers/mobile apps)
    private final CopyOnWriteArrayList<SseEmitter> emitters = new CopyOnWriteArrayList<>();

    public IotController(RestClient.Builder builder) {
        this.restClient = builder.build();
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

        return emitter;
    }

    /**
     * 2. POST /api/v1/iot/pitch-live
     * Lightweight telemetry endpoint for the ESP32 to send 200ms rapid pitch updates.
     */
    @PostMapping("/pitch-live")
    public ResponseEntity<Void> receiveLivePitch(@RequestBody PitchLiveRequest req) {
        // Run broadcast in a separate thread so it doesn't block the ESP32's fast POST requests
        CompletableFuture.runAsync(() -> broadcast("pitch-live", req));
        return ResponseEntity.ok().build();
    }

    /**
     * 3. POST /api/v1/iot/pitch-feedback
     * Existing endpoint for Button 2: hits the AI coach, then broadcasts the result.
     */
    @PostMapping("/pitch-feedback")
    public ResponseEntity<PitchFeedbackResponse> receivePitchEvent(@RequestBody PitchEventRequest req) {
        String prompt = String.format(
            "Student is practicing Indian classical vocals with Sa=%.1f Hz. " +
            "They sang %s at %.1f Hz (%+d cents, %s). " +
            "Give one brief, actionable vocal correction tip.",
            req.saHz(), req.swara(), req.detectedHz(), req.cents(), req.status()
        );

        Map<String, Object> nluPayload = Map.of(
            "message", prompt,
            "userId", req.deviceId() != null ? req.deviceId() : "esp32-naada-01"
        );

        String fullFeedback;
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> nluResp = restClient.post()
                .uri(NLU_URL)
                .contentType(MediaType.APPLICATION_JSON)
                .body(nluPayload)
                .retrieve()
                .body(Map.class);

            Object reply = (nluResp != null)
                ? nluResp.getOrDefault("reply", nluResp.getOrDefault("response", "Keep steady breath and focus on pitch."))
                : "Keep steady breath and focus on pitch.";
            fullFeedback = String.valueOf(reply);
        } catch (Exception e) {
            fullFeedback = "NLU unreachable: " + e.getMessage();
        }

        // Clean & trim for OLED display
        String oledTip = fullFeedback.replaceAll("[\\r\\n\"]+", " ").trim();
        if (oledTip.length() > 38) oledTip = oledTip.substring(0, 35) + "...";

        PitchFeedbackResponse response = new PitchFeedbackResponse(
            req.swara(),
            req.status(),
            oledTip,
            fullFeedback
        );

        // Broadcast the feedback to the frontend dashboard
        broadcast("pitch-feedback", response);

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
            } catch (IOException e) {
                emitters.remove(emitter);
            }
        }
    }
}
