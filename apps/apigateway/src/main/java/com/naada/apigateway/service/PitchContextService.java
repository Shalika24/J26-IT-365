package com.naada.apigateway.service;

import com.naada.apigateway.dto.PitchEventRequest;
import com.naada.apigateway.dto.PitchLiveRequest;
import com.naada.apigateway.dto.PitchWindowSummary;
import com.naada.apigateway.dto.SessionContextRequest;
import com.naada.apigateway.dto.SessionContextResponse;
import org.springframework.stereotype.Service;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Maintains per-device real-time practice context in memory:
 * <ul>
 *   <li>Rolling 5-second (~20-frame) pitch telemetry buffer fed by {@code /api/v1/iot/pitch-live}</li>
 *   <li>Active session state ({@code instrument} and {@code songTitle}) set via {@code /api/v1/iot/session-context}</li>
 *   <li>Last 5 AI coaching tips per device/user to avoid repeating generic advice</li>
 * </ul>
 */
@Service
public class PitchContextService {

    public static final String DEFAULT_DEVICE_ID = "esp32-naada-01";
    public static final String DEFAULT_INSTRUMENT = "VOCAL";
    public static final Set<String> SUPPORTED_INSTRUMENTS = Set.of("VOCAL", "VIOLIN", "GUITAR");

    private static final long WINDOW_MS = 5_000L;
    private static final int MAX_BUFFER_FRAMES = 25;
    private static final int MAX_TIP_HISTORY = 5;

    private record TimestampedFrame(
        long timestampMs,
        Float saHz,
        Float detectedHz,
        String swara,
        Integer cents,
        String status
    ) {
        boolean isVoiced() {
            if (swara == null || swara.isBlank() || "--".equals(swara.trim())) {
                return false;
            }
            if (detectedHz == null || detectedHz <= 0f) {
                return false;
            }
            if (status != null) {
                String s = status.trim().toUpperCase(Locale.ROOT);
                if ("SILENT".equals(s) || "SILENCE".equals(s)) {
                    return false;
                }
            }
            return cents != null;
        }
    }

    private final ConcurrentHashMap<String, Deque<TimestampedFrame>> pitchBuffers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, SessionContextResponse> sessionContexts = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Deque<String>> tipHistories = new ConcurrentHashMap<>();

    public String resolveDeviceId(String deviceId) {
        return (deviceId == null || deviceId.isBlank()) ? DEFAULT_DEVICE_ID : deviceId.trim();
    }

    public String normalizeInstrument(String instrument) {
        if (instrument == null || instrument.isBlank()) {
            return DEFAULT_INSTRUMENT;
        }
        String upper = instrument.trim().toUpperCase(Locale.ROOT);
        if ("VOCALS".equals(upper) || "VOICE".equals(upper) || "SINGING".equals(upper)) {
            return "VOCAL";
        }
        return SUPPORTED_INSTRUMENTS.contains(upper) ? upper : DEFAULT_INSTRUMENT;
    }

    /**
     * Records a live telemetry frame into the rolling 5-second window for the device.
     */
    public void recordLivePitch(PitchLiveRequest req) {
        if (req == null) {
            return;
        }
        String deviceId = resolveDeviceId(req.deviceId());
        long now = System.currentTimeMillis();
        TimestampedFrame frame = new TimestampedFrame(
            now,
            req.saHz(),
            req.detectedHz(),
            req.swara(),
            req.cents(),
            req.status()
        );

        Deque<TimestampedFrame> deque = pitchBuffers.computeIfAbsent(deviceId, k -> new ArrayDeque<>());
        synchronized (deque) {
            deque.addLast(frame);
            pruneLocked(deque, now);
        }
    }

    /**
     * Updates active instrument and song context for a device.
     */
    public SessionContextResponse updateSessionContext(SessionContextRequest req) {
        String deviceId = resolveDeviceId(req != null ? req.deviceId() : null);
        SessionContextResponse existing = sessionContexts.get(deviceId);

        String instrument = (req != null && req.instrument() != null && !req.instrument().isBlank())
            ? normalizeInstrument(req.instrument())
            : (existing != null ? existing.instrument() : DEFAULT_INSTRUMENT);

        String songTitle;
        if (req != null && req.songTitle() != null) {
            String trimmed = req.songTitle().trim();
            songTitle = trimmed.isEmpty() ? null : trimmed;
        } else {
            songTitle = existing != null ? existing.songTitle() : null;
        }

        SessionContextResponse updated = new SessionContextResponse(
            deviceId,
            instrument,
            songTitle,
            System.currentTimeMillis()
        );
        sessionContexts.put(deviceId, updated);
        return updated;
    }

    /**
     * Returns active session context, defaulting to VOCAL when unset.
     */
    public SessionContextResponse getSessionContext(String deviceId) {
        String resolvedId = resolveDeviceId(deviceId);
        return sessionContexts.computeIfAbsent(
            resolvedId,
            id -> new SessionContextResponse(id, DEFAULT_INSTRUMENT, null, System.currentTimeMillis())
        );
    }

    /**
     * Stores a coaching tip in the per-device/user 5-item history ring buffer.
     */
    public void recordCoachingTip(String key, String tip) {
        if (tip == null || tip.isBlank()) {
            return;
        }
        String resolvedKey = resolveDeviceId(key);
        Deque<String> history = tipHistories.computeIfAbsent(resolvedKey, k -> new ArrayDeque<>());
        synchronized (history) {
            history.addLast(tip.trim());
            while (history.size() > MAX_TIP_HISTORY) {
                history.removeFirst();
            }
        }
    }

    /**
     * Retrieves up to the last 5 AI coaching tips for this device/user.
     */
    public List<String> getRecentHistory(String key) {
        String resolvedKey = resolveDeviceId(key);
        Deque<String> history = tipHistories.get(resolvedKey);
        if (history == null) {
            return Collections.emptyList();
        }
        synchronized (history) {
            return new ArrayList<>(history);
        }
    }

    /**
     * Summarizes the rolling 5-second pitch window for the given device.
     */
    public PitchWindowSummary summarizeWindow(String deviceId) {
        return summarizeWindowWithFallback(deviceId, null);
    }

    /**
     * Summarizes the rolling 5-second pitch window, falling back to an immediate
     * Button-2 {@link PitchEventRequest} snapshot when no live frames are buffered yet.
     */
    public PitchWindowSummary summarizeWindowWithFallback(String deviceId, PitchEventRequest fallbackEvent) {
        String resolvedId = resolveDeviceId(deviceId != null ? deviceId : (fallbackEvent != null ? fallbackEvent.deviceId() : null));
        long now = System.currentTimeMillis();

        List<TimestampedFrame> snapshot = new ArrayList<>();
        Deque<TimestampedFrame> deque = pitchBuffers.get(resolvedId);
        if (deque != null) {
            synchronized (deque) {
                pruneLocked(deque, now);
                snapshot.addAll(deque);
            }
        }

        List<TimestampedFrame> voiced = new ArrayList<>();
        Float latestSaHz = null;
        for (TimestampedFrame f : snapshot) {
            if (f.saHz() != null && f.saHz() > 0f) {
                latestSaHz = f.saHz();
            }
            if (f.isVoiced()) {
                voiced.add(f);
            }
        }

        // If a Button-2 event arrived without prior live frames, synthesize a 1-frame window from the event itself.
        if (voiced.isEmpty() && fallbackEvent != null) {
            TimestampedFrame synthetic = new TimestampedFrame(
                now,
                fallbackEvent.saHz(),
                fallbackEvent.detectedHz(),
                fallbackEvent.swara(),
                fallbackEvent.cents(),
                fallbackEvent.status()
            );
            if (synthetic.saHz() != null && synthetic.saHz() > 0f) {
                latestSaHz = synthetic.saHz();
            }
            if (synthetic.isVoiced()) {
                voiced.add(synthetic);
            } else {
                return new PitchWindowSummary(
                    resolvedId,
                    "STABLE",
                    fallbackEvent.cents() != null ? fallbackEvent.cents() : 0.0,
                    0.0,
                    0.0,
                    fallbackEvent.swara() != null && !"--".equals(fallbackEvent.swara())
                        ? List.of(fallbackEvent.swara())
                        : List.of(),
                    latestSaHz,
                    fallbackEvent.detectedHz(),
                    fallbackEvent.swara(),
                    fallbackEvent.cents(),
                    fallbackEvent.status(),
                    0
                );
            }
        }

        if (voiced.isEmpty()) {
            return new PitchWindowSummary(
                resolvedId,
                "STABLE",
                0.0,
                0.0,
                0.0,
                List.of(),
                latestSaHz,
                null,
                null,
                null,
                "SILENT",
                0
            );
        }

        // Compute avgCents and jitterStdDev
        double sum = 0.0;
        for (TimestampedFrame f : voiced) {
            sum += f.cents();
        }
        double avgCents = sum / voiced.size();

        double sqSum = 0.0;
        for (TimestampedFrame f : voiced) {
            double diff = f.cents() - avgCents;
            sqSum += diff * diff;
        }
        double jitterStdDev = Math.sqrt(sqSum / voiced.size());

        // Held duration for the current contiguous voiced swara at the end of the buffer
        TimestampedFrame lastVoiced = voiced.get(voiced.size() - 1);
        String currentSwara = lastVoiced.swara();
        long holdStartTs = lastVoiced.timestampMs();
        for (int i = voiced.size() - 2; i >= 0; i--) {
            TimestampedFrame prev = voiced.get(i);
            if (currentSwara.equals(prev.swara()) && (holdStartTs - prev.timestampMs()) <= 1_200L) {
                holdStartTs = prev.timestampMs();
            } else {
                break;
            }
        }
        double heldDurationSec = voiced.size() == 1
            ? 0.25
            : Math.max(0.25, Math.min(5.0, (lastVoiced.timestampMs() - holdStartTs) / 1000.0));

        // Consecutive-deduplicated list of recent swaras in the 5-second window
        List<String> recentSwaras = new ArrayList<>();
        for (TimestampedFrame f : voiced) {
            if (recentSwaras.isEmpty() || !recentSwaras.get(recentSwaras.size() - 1).equals(f.swara())) {
                recentSwaras.add(f.swara());
            }
        }
        if (recentSwaras.size() > 8) {
            recentSwaras = new ArrayList<>(recentSwaras.subList(recentSwaras.size() - 8, recentSwaras.size()));
        }

        String trend = classifyTrend(voiced, avgCents, jitterStdDev);

        return new PitchWindowSummary(
            resolvedId,
            trend,
            round1(avgCents),
            round1(jitterStdDev),
            round2(heldDurationSec),
            recentSwaras,
            latestSaHz != null ? latestSaHz : lastVoiced.saHz(),
            lastVoiced.detectedHz(),
            lastVoiced.swara(),
            lastVoiced.cents(),
            lastVoiced.status(),
            voiced.size()
        );
    }

    private String classifyTrend(List<TimestampedFrame> voiced, double avgCents, double jitterStdDev) {
        int n = voiced.size();
        if (n < 3) {
            if (avgCents > 10.0) {
                return "DRIFTING_SHARP";
            }
            if (avgCents < -10.0) {
                return "DRIFTING_FLAT";
            }
            return "STABLE";
        }

        int mid = n / 2;
        double firstHalfSum = 0.0;
        for (int i = 0; i < mid; i++) {
            firstHalfSum += voiced.get(i).cents();
        }
        double firstHalfAvg = firstHalfSum / mid;

        double secondHalfSum = 0.0;
        for (int i = mid; i < n; i++) {
            secondHalfSum += voiced.get(i).cents();
        }
        double secondHalfAvg = secondHalfSum / (n - mid);
        double driftDelta = secondHalfAvg - firstHalfAvg;

        // Count meaningful direction reversals to detect pitch oscillation / vibrato instability
        int reversals = 0;
        int lastDir = 0;
        int minCents = Integer.MAX_VALUE;
        int maxCents = Integer.MIN_VALUE;
        for (int i = 0; i < n; i++) {
            int c = voiced.get(i).cents();
            if (c < minCents) minCents = c;
            if (c > maxCents) maxCents = c;
            if (i > 0) {
                int step = c - voiced.get(i - 1).cents();
                if (Math.abs(step) >= 5) {
                    int dir = step > 0 ? 1 : -1;
                    if (lastDir != 0 && dir != lastDir) {
                        reversals++;
                    }
                    lastDir = dir;
                }
            }
        }
        int span = maxCents - minCents;

        if (jitterStdDev >= 11.0 && reversals >= 2 && span >= 18 && Math.abs(driftDelta) < 8.0) {
            return "OSCILLATING";
        }
        if (driftDelta >= 6.0 || (avgCents > 10.0 && driftDelta >= 2.0)) {
            return "DRIFTING_SHARP";
        }
        if (driftDelta <= -6.0 || (avgCents < -10.0 && driftDelta <= -2.0)) {
            return "DRIFTING_FLAT";
        }
        if (jitterStdDev >= 13.0) {
            return "OSCILLATING";
        }
        if (avgCents > 12.0) {
            return "DRIFTING_SHARP";
        }
        if (avgCents < -12.0) {
            return "DRIFTING_FLAT";
        }
        return "STABLE";
    }

    private void pruneLocked(Deque<TimestampedFrame> deque, long nowMs) {
        long cutoff = nowMs - WINDOW_MS;
        while (!deque.isEmpty() && deque.peekFirst().timestampMs() < cutoff) {
            deque.removeFirst();
        }
        while (deque.size() > MAX_BUFFER_FRAMES) {
            deque.removeFirst();
        }
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }

    private static double round2(double value) {
        return Math.round(value * 100.0) / 100.0;
    }
}
