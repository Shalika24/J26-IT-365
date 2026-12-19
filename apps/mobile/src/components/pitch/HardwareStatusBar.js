import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Animated } from 'react-native';
import { COLORS, CONNECTION_META, MONO_FONT, formatHz } from './pitchTheme';

function PulseDot({ color, pulse }) {
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!pulse) {
      anim.stopAnimation();
      anim.setValue(0);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.timing(anim, { toValue: 1, duration: 1400, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, anim]);

  const haloScale = anim.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] });
  const haloOpacity = anim.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] });

  return (
    <View style={styles.dotWrap}>
      {pulse && (
        <Animated.View
          style={[
            styles.dotHalo,
            { backgroundColor: color, opacity: haloOpacity, transform: [{ scale: haloScale }] },
          ]}
        />
      )}
      <View style={[styles.dot, { backgroundColor: color }]} />
    </View>
  );
}

/**
 * HardwareStatusBar — LIVE/OFFLINE indicator, device id, tonic and Demo toggle.
 */
export default function HardwareStatusBar({
  connectionStatus,
  retryInMs,
  deviceId,
  saHz,
  isSimulating,
  onToggleSimulate,
}) {
  const meta = CONNECTION_META[connectionStatus] || CONNECTION_META.OFFLINE;
  const retryLabel =
    connectionStatus === 'OFFLINE' && retryInMs ? `retry in ${Math.round(retryInMs / 1000)}s` : null;

  return (
    <View style={styles.bar}>
      <View style={styles.topRow}>
        <View style={[styles.statusPill, { borderColor: `${meta.color}55`, backgroundColor: `${meta.color}14` }]}>
          <PulseDot color={meta.color} pulse={meta.pulse} />
          <Text style={[styles.statusText, { color: meta.color }]}>{meta.label}</Text>
        </View>

        <TouchableOpacity
          onPress={onToggleSimulate}
          activeOpacity={0.8}
          style={[styles.simToggle, isSimulating && styles.simToggleOn]}
          accessibilityRole="switch"
          accessibilityState={{ checked: isSimulating }}
          accessibilityLabel="Demo mode: simulate hardware pitch data"
        >
          <View style={[styles.simKnobTrack, isSimulating && styles.simKnobTrackOn]}>
            <View style={[styles.simKnob, isSimulating && styles.simKnobOn]} />
          </View>
          <Text style={[styles.simText, isSimulating && styles.simTextOn]}>Simulate</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.metaRow}>
        <View style={styles.metaChip}>
          <Text style={styles.metaLabel}>DEVICE</Text>
          <Text style={styles.metaValue} numberOfLines={1}>
            {deviceId || '—'}
          </Text>
        </View>
        <View style={styles.metaChip}>
          <Text style={styles.metaLabel}>TONIC</Text>
          <Text style={styles.metaValue} numberOfLines={1}>
            Sa = {formatHz(saHz)} Hz
          </Text>
        </View>
        {retryLabel && <Text style={styles.retryText}>{retryLabel}</Text>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 14,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
  },
  statusText: {
    fontSize: 11,
    fontWeight: 'bold',
    letterSpacing: 1.2,
  },
  dotWrap: {
    width: 10,
    height: 10,
    marginRight: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotHalo: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  simToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  simToggleOn: {
    backgroundColor: '#30183b',
    borderColor: '#4a2559',
  },
  simKnobTrack: {
    width: 22,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#2a2a2a',
    marginRight: 6,
    padding: 2,
    justifyContent: 'center',
  },
  simKnobTrackOn: {
    backgroundColor: '#4a2559',
  },
  simKnob: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.textDim,
  },
  simKnobOn: {
    alignSelf: 'flex-end',
    backgroundColor: COLORS.violet,
  },
  simText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textDim,
  },
  simTextOn: {
    color: COLORS.violet,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.cardInner,
    borderWidth: 1,
    borderColor: '#203a40',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginRight: 8,
    marginBottom: 4,
    flexShrink: 1,
  },
  metaLabel: {
    fontSize: 9,
    fontWeight: 'bold',
    color: COLORS.textDim,
    letterSpacing: 1,
    marginRight: 6,
  },
  metaValue: {
    fontSize: 12,
    color: COLORS.cyan,
    fontFamily: MONO_FONT,
    flexShrink: 1,
  },
  retryText: {
    fontSize: 11,
    color: COLORS.textDim,
    marginBottom: 4,
  },
});
