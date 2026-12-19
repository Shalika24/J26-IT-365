import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import usePitchStream from '../../hooks/usePitchStream';
import HardwareStatusBar from './HardwareStatusBar';
import SwaraTunerCard from './SwaraTunerCard';
import PitchStabilityGraph from './PitchStabilityGraph';
import AiCoachFeed from './AiCoachFeed';
import { COLORS } from './pitchTheme';

/**
 * PitchMonitor — self-contained "Naada Pitch Practice Monitor" section for the Home screen.
 * Owns the SSE subscription (via usePitchStream) and composes the four sub-modules.
 */
export default function PitchMonitor({ style }) {
  const stream = usePitchStream();

  return (
    <View style={[styles.section, style]}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Pitch Practice Monitor</Text>
        <Text style={styles.sectionTag}>ESP32-S3 · Live</Text>
      </View>

      <View style={styles.body}>
        <HardwareStatusBar
          connectionStatus={stream.connectionStatus}
          retryInMs={stream.retryInMs}
          deviceId={stream.deviceId}
          saHz={stream.saHz}
          isSimulating={stream.isSimulating}
          onToggleSimulate={stream.toggleSimulation}
        />
        <SwaraTunerCard live={stream.live} />
        <PitchStabilityGraph history={stream.history} windowMs={stream.historyWindowMs} />
        <AiCoachFeed feed={stream.feed} onClear={stream.clearFeed} />
      </View>
    </View>
  );
}

// Section header styles intentionally mirror HomeScreen's sectionHeader / sectionTitle.
const styles = StyleSheet.create({
  section: {
    marginBottom: 30,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: COLORS.text,
  },
  sectionTag: {
    fontSize: 14,
    color: COLORS.cyan,
    fontWeight: '600',
  },
  body: {
    paddingHorizontal: 20,
  },
});
