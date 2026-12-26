import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS, GAUGE_RANGE, IN_TUNE_THRESHOLD, MONO_FONT, getStatusMeta } from './pitchTheme';

const CHART_HEIGHT = 150;
const Y_GUTTER = 30;
const LINE_THICKNESS = 2.5;
const GAP_BREAK_MS = 1000; // don't connect points separated by more than this
const Y_TICKS = [50, 25, 0, -25, -50];

/**
 * PitchStabilityGraph — dependency-free rolling cents chart.
 * Lines are drawn as rotated Views so no react-native-svg / native rebuild is required.
 */
export default function PitchStabilityGraph({ history, windowMs = 15000 }) {
  const [width, setWidth] = useState(0);
  const [now, setNow] = useState(Date.now());

  // Keep the chart scrolling smoothly even if the stream pauses.
  const hasData = history.length > 0;
  useEffect(() => {
    if (!hasData) return undefined;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [hasData]);

  const latestT = hasData ? history[history.length - 1].t : 0;
  const tNow = Math.max(now, latestT);
  const plotW = Math.max(0, width - Y_GUTTER);

  const yFor = (c) => ((GAUGE_RANGE - c) / (GAUGE_RANGE * 2)) * CHART_HEIGHT;
  const xFor = (t) => ((t - (tNow - windowMs)) / windowMs) * plotW;

  const { segments, lastPoint, stats } = useMemo(() => {
    const segs = [];
    const start = tNow - windowMs;
    let voiced = 0;
    let tuned = 0;
    let sumAbs = 0;
    let last = null;

    for (let i = 0; i < history.length; i += 1) {
      const p = history[i];
      if (p.t < start || p.cents == null) continue;
      voiced += 1;
      sumAbs += Math.abs(p.cents);
      if (p.status === 'IN_TUNE') tuned += 1;
      last = p;

      const prev = history[i - 1];
      if (!prev || prev.cents == null || prev.t < start || p.t - prev.t > GAP_BREAK_MS) continue;

      const x1 = xFor(prev.t);
      const y1 = yFor(prev.cents);
      const x2 = xFor(p.t);
      const y2 = yFor(p.cents);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 0.5) continue;
      segs.push({
        key: p.id || `seg-${p.t}-${i}`,
        left: (x1 + x2) / 2 - len / 2,
        top: (y1 + y2) / 2 - LINE_THICKNESS / 2,
        width: len,
        angle: Math.atan2(dy, dx),
        color: getStatusMeta(p.status).color,
      });
    }

    return {
      segments: segs,
      lastPoint: last,
      stats: {
        inTunePct: voiced ? Math.round((tuned / voiced) * 100) : null,
        avgDev: voiced ? Math.round(sumAbs / voiced) : null,
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, tNow, plotW, windowMs]);

  const bandTop = yFor(IN_TUNE_THRESHOLD);
  const bandHeight = yFor(-IN_TUNE_THRESHOLD) - bandTop;
  const showLastDot = lastPoint && tNow - lastPoint.t < GAP_BREAK_MS;
  const lastMeta = lastPoint ? getStatusMeta(lastPoint.status) : null;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>Pitch Stability</Text>
          <Text style={styles.subtitle}>Cents deviation · last {Math.round(windowMs / 1000)}s</Text>
        </View>
        <View style={styles.statsRow}>
          <View style={styles.stat}>
            <Text style={[styles.statValue, { color: COLORS.inTuneBright }]}>
              {stats.inTunePct == null ? '--' : `${stats.inTunePct}%`}
            </Text>
            <Text style={styles.statLabel}>in tune</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{stats.avgDev == null ? '--' : `±${stats.avgDev}c`}</Text>
            <Text style={styles.statLabel}>avg dev</Text>
          </View>
        </View>
      </View>

      <View style={styles.chartRow} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {/* Y axis */}
        <View style={styles.yAxis}>
          {Y_TICKS.map((t) => (
            <Text key={t} style={[styles.yLabel, { top: yFor(t) - 6 }]}>
              {t > 0 ? `+${t}` : t}
            </Text>
          ))}
        </View>

        {/* Plot */}
        <View style={styles.plot}>
          {Y_TICKS.map((t) => (
            <View key={t} style={[styles.gridLine, { top: yFor(t) }, t === 0 && styles.zeroLine]} />
          ))}
          <View style={[styles.band, { top: bandTop, height: bandHeight }]} />

          {segments.map((s) => (
            <View
              key={s.key}
              style={[
                styles.segment,
                {
                  left: s.left,
                  top: s.top,
                  width: s.width,
                  backgroundColor: s.color,
                  transform: [{ rotate: `${s.angle}rad` }],
                },
              ]}
            />
          ))}

          {showLastDot && (
            <View
              style={[
                styles.lastDot,
                {
                  left: xFor(lastPoint.t) - 5,
                  top: yFor(lastPoint.cents) - 5,
                  backgroundColor: lastMeta.color,
                  shadowColor: lastMeta.color,
                },
              ]}
            />
          )}

          {!hasData && (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>Waiting for pitch data…</Text>
              <Text style={styles.emptyHint}>Sing into your Naada device or enable Simulate</Text>
            </View>
          )}
        </View>
      </View>

      <View style={styles.xAxis}>
        {['-15s', '-10s', '-5s', 'now'].map((l) => (
          <Text key={l} style={styles.xLabel}>
            {l}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  title: {
    fontSize: 16,
    fontWeight: 'bold',
    color: COLORS.text,
  },
  subtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  statsRow: {
    flexDirection: 'row',
  },
  stat: {
    alignItems: 'flex-end',
    marginLeft: 14,
  },
  statValue: {
    fontSize: 15,
    fontWeight: 'bold',
    color: COLORS.textSoft,
    fontFamily: MONO_FONT,
  },
  statLabel: {
    fontSize: 10,
    color: COLORS.textDim,
  },
  chartRow: {
    flexDirection: 'row',
    height: CHART_HEIGHT,
  },
  yAxis: {
    width: Y_GUTTER,
    height: CHART_HEIGHT,
  },
  yLabel: {
    position: 'absolute',
    right: 6,
    fontSize: 9,
    color: COLORS.textDim,
    fontFamily: MONO_FONT,
  },
  plot: {
    flex: 1,
    height: CHART_HEIGHT,
    overflow: 'hidden',
    backgroundColor: COLORS.cardInner,
    borderRadius: 8,
  },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#2a2a2a',
  },
  zeroLine: {
    height: 1,
    backgroundColor: 'rgba(16,185,129,0.5)',
  },
  band: {
    position: 'absolute',
    left: 0,
    right: 0,
    backgroundColor: 'rgba(16,185,129,0.12)',
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: 'rgba(16,185,129,0.3)',
  },
  segment: {
    position: 'absolute',
    height: LINE_THICKNESS,
    borderRadius: LINE_THICKNESS / 2,
  },
  lastDot: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: COLORS.card,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 6,
    elevation: 4,
  },
  empty: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  emptyText: {
    fontSize: 13,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  emptyHint: {
    fontSize: 11,
    color: COLORS.textDim,
    marginTop: 4,
    textAlign: 'center',
  },
  xAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginLeft: Y_GUTTER,
    marginTop: 6,
  },
  xLabel: {
    fontSize: 9,
    color: COLORS.textDim,
    fontFamily: MONO_FONT,
  },
});
