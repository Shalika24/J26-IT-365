import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Animated } from 'react-native';
import {
  COLORS,
  GAUGE_RANGE,
  IN_TUNE_THRESHOLD,
  MONO_FONT,
  clampCents,
  formatCents,
  formatHz,
  getStatusMeta,
} from './pitchTheme';

const LED_COUNT = 15; // matches a short WS2812B segment; centre LED = in tune
const TICKS = [-50, -25, -10, 0, 10, 25, 50];

/** Horizontal -50c..+50c needle gauge. */
function TunerGauge({ cents, status, silent }) {
  const [width, setWidth] = useState(0);
  const anim = useRef(new Animated.Value(0)).current;
  const meta = getStatusMeta(status);

  useEffect(() => {
    Animated.spring(anim, {
      toValue: silent || cents == null ? 0 : clampCents(cents),
      useNativeDriver: true,
      speed: 18,
      bounciness: 5,
    }).start();
  }, [cents, silent, anim]);

  const translateX = useMemo(
    () =>
      anim.interpolate({
        inputRange: [-GAUGE_RANGE, GAUGE_RANGE],
        outputRange: [0, Math.max(0, width)],
        extrapolate: 'clamp',
      }),
    [anim, width],
  );

  const pct = (c) => `${((c + GAUGE_RANGE) / (GAUGE_RANGE * 2)) * 100}%`;
  const zoneFlex = (GAUGE_RANGE - IN_TUNE_THRESHOLD) / (GAUGE_RANGE * 2);
  const inTuneFlex = (IN_TUNE_THRESHOLD * 2) / (GAUGE_RANGE * 2);
  const needleColor = silent ? COLORS.silent : meta.color;

  return (
    <View style={styles.gauge}>
      <View style={styles.trackWrap} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        <View style={styles.track}>
          <View style={[styles.zone, { flex: zoneFlex, backgroundColor: 'rgba(77,141,255,0.22)' }]} />
          <View style={[styles.zone, styles.zoneInTune, { flex: inTuneFlex }]} />
          <View style={[styles.zone, { flex: zoneFlex, backgroundColor: 'rgba(255,107,107,0.22)' }]} />
        </View>
        <View style={[styles.centerMark, { left: pct(0) }]} />

        {width > 0 && (
          <Animated.View
            style={[
              styles.needle,
              {
                backgroundColor: needleColor,
                shadowColor: needleColor,
                opacity: silent ? 0.35 : 1,
                transform: [{ translateX }],
              },
            ]}
          >
            <View style={[styles.needleCap, { backgroundColor: needleColor }]} />
          </Animated.View>
        )}
      </View>

      <View style={styles.tickRow}>
        {TICKS.map((t) => (
          <Text
            key={t}
            style={[
              styles.tickLabel,
              { left: pct(t) },
              Math.abs(t) === IN_TUNE_THRESHOLD && { color: COLORS.inTune },
            ]}
          >
            {t > 0 ? `+${t}` : t}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** Row of LEDs mirroring the hardware WS2812B strip. */
function LedStrip({ cents, status, silent }) {
  const meta = getStatusMeta(status);
  const lit =
    silent || cents == null
      ? -1
      : Math.round(((clampCents(cents) + GAUGE_RANGE) / (GAUGE_RANGE * 2)) * (LED_COUNT - 1));
  const centre = (LED_COUNT - 1) / 2;

  return (
    <View style={styles.ledRow}>
      {Array.from({ length: LED_COUNT }).map((_, i) => {
        const dist = lit < 0 ? 99 : Math.abs(i - lit);
        const on = dist === 0;
        const near = dist === 1;
        return (
          <View
            key={i}
            style={[
              styles.led,
              i === centre && styles.ledCentre,
              (on || near) && {
                backgroundColor: meta.color,
                opacity: on ? 1 : 0.35,
                shadowColor: meta.color,
                shadowOpacity: on ? 0.9 : 0,
                shadowRadius: 6,
                shadowOffset: { width: 0, height: 0 },
                elevation: on ? 4 : 0,
              },
            ]}
          />
        );
      })}
    </View>
  );
}

/**
 * SwaraTunerCard — primary live readout: swara, Hz, cents, gauge and LED mirror.
 */
export default function SwaraTunerCard({ live }) {
  const silent = !live || live.silent;
  const status = silent ? 'SILENT' : live.status;
  const meta = getStatusMeta(status);
  const inTune = status === 'IN_TUNE';
  const swaraLabel = silent ? '--' : live.swara;

  // Bump animation when the swara changes
  const bump = useRef(new Animated.Value(1)).current;
  const prevSwara = useRef(swaraLabel);
  useEffect(() => {
    if (prevSwara.current !== swaraLabel && swaraLabel !== '--') {
      bump.setValue(0.88);
      Animated.spring(bump, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: 10 }).start();
    }
    prevSwara.current = swaraLabel;
  }, [swaraLabel, bump]);

  return (
    <View
      style={[
        styles.card,
        { borderColor: silent ? COLORS.borderStrong : meta.border },
        inTune && styles.cardGlow,
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.tag}>
          <View style={styles.tagDot} />
          <Text style={styles.tagText}>Live Swara Tuner</Text>
        </View>
        <View style={[styles.statusBadge, { backgroundColor: meta.tint, borderColor: meta.border }]}>
          <Text style={[styles.statusBadgeText, { color: meta.color }]}>{meta.label}</Text>
        </View>
      </View>

      <View style={styles.readout}>
        <Animated.Text
          style={[
            styles.swara,
            { color: silent ? '#444' : inTune ? COLORS.inTuneBright : COLORS.text, transform: [{ scale: bump }] },
            inTune && styles.swaraGlow,
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit
          accessibilityLabel={silent ? 'Silent' : `Swara ${swaraLabel}`}
        >
          {swaraLabel}
        </Animated.Text>

        <View style={styles.subReadout}>
          <View style={styles.hzBlock}>
            <Text style={styles.hzValue}>{silent ? '--' : formatHz(live.detectedHz)}</Text>
            <Text style={styles.hzUnit}>Hz</Text>
          </View>
          <View style={[styles.centsChip, { borderColor: meta.border, backgroundColor: meta.tint }]}>
            <Text style={[styles.centsText, { color: silent ? COLORS.textDim : meta.color }]}>
              {silent ? '--' : formatCents(live.cents)}
            </Text>
          </View>
        </View>
      </View>

      <TunerGauge cents={silent ? null : live.cents} status={status} silent={silent} />

      <View style={styles.ledHeader}>
        <Text style={styles.ledLabel}>LED STRIP MIRROR</Text>
        <Text style={styles.ledLegend}>
          <Text style={{ color: COLORS.flat }}>● Flat </Text>
          <Text style={{ color: COLORS.inTuneBright }}>● In tune </Text>
          <Text style={{ color: COLORS.sharp }}>● Sharp</Text>
        </Text>
      </View>
      <LedStrip cents={silent ? null : live.cents} status={status} silent={silent} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.card,
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    marginBottom: 14,
  },
  cardGlow: {
    shadowColor: COLORS.inTune,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.45,
    shadowRadius: 14,
    elevation: 6,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#12252a',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#1a3a42',
  },
  tagDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.cyan,
    marginRight: 8,
  },
  tagText: {
    color: '#ccc',
    fontSize: 12,
    fontWeight: '600',
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: 'bold',
    letterSpacing: 1,
  },
  readout: {
    alignItems: 'center',
    paddingVertical: 14,
  },
  swara: {
    fontSize: 84,
    fontWeight: '900',
    letterSpacing: 1,
    lineHeight: 96,
  },
  swaraGlow: {
    textShadowColor: COLORS.inTune,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 18,
  },
  subReadout: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  hzBlock: {
    flexDirection: 'row',
    alignItems: 'baseline',
    marginRight: 12,
  },
  hzValue: {
    fontSize: 22,
    fontWeight: 'bold',
    color: COLORS.textSoft,
    fontFamily: MONO_FONT,
  },
  hzUnit: {
    fontSize: 13,
    color: COLORS.textMuted,
    marginLeft: 4,
  },
  centsChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    minWidth: 58,
    alignItems: 'center',
  },
  centsText: {
    fontSize: 16,
    fontWeight: 'bold',
    fontFamily: MONO_FONT,
  },
  gauge: {
    marginTop: 4,
    marginBottom: 18,
  },
  trackWrap: {
    height: 30,
    justifyContent: 'center',
    marginHorizontal: 10,
  },
  track: {
    height: 12,
    borderRadius: 6,
    overflow: 'hidden',
    flexDirection: 'row',
    backgroundColor: '#222',
  },
  zone: {
    height: '100%',
  },
  zoneInTune: {
    backgroundColor: 'rgba(16,185,129,0.45)',
  },
  centerMark: {
    position: 'absolute',
    width: 2,
    height: 20,
    marginLeft: -1,
    backgroundColor: 'rgba(255,255,255,0.35)',
    borderRadius: 1,
  },
  needle: {
    position: 'absolute',
    left: -2,
    top: 0,
    width: 4,
    height: 30,
    borderRadius: 2,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 6,
    elevation: 5,
    alignItems: 'center',
  },
  needleCap: {
    position: 'absolute',
    top: -4,
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  tickRow: {
    height: 16,
    marginTop: 6,
    marginHorizontal: 10,
  },
  tickLabel: {
    position: 'absolute',
    width: 30,
    marginLeft: -15,
    textAlign: 'center',
    fontSize: 10,
    color: COLORS.textDim,
    fontFamily: MONO_FONT,
  },
  ledHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  ledLabel: {
    fontSize: 9,
    fontWeight: 'bold',
    color: COLORS.textDim,
    letterSpacing: 1,
  },
  ledLegend: {
    fontSize: 10,
  },
  ledRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#0e0e0e',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: '#222',
  },
  led: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#262626',
  },
  ledCentre: {
    borderWidth: 1,
    borderColor: 'rgba(16,185,129,0.6)',
  },
});
