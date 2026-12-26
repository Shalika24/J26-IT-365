import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import usePitchStream from '../../hooks/usePitchStream';
import { COACH_ASK_URL, IOT_SESSION_CONTEXT_URL } from '../../config/env';
import HardwareStatusBar from './HardwareStatusBar';
import SwaraTunerCard from './SwaraTunerCard';
import PitchStabilityGraph from './PitchStabilityGraph';
import AiCoachFeed from './AiCoachFeed';
import { COLORS, MONO_FONT } from './pitchTheme';

const INSTRUMENTS = [
  { key: 'VOCAL', label: 'Vocal', icon: '🎤', accent: COLORS.cyan },
  { key: 'VIOLIN', label: 'Violin', icon: '🎻', accent: COLORS.violet },
  { key: 'GUITAR', label: 'Guitar', icon: '🎸', accent: '#f59e0b' },
];

/**
 * PitchMonitor — self-contained "Naada Pitch Practice Monitor" section for the Home screen.
 * Owns the SSE subscription (via usePitchStream), active instrument/song session state,
 * and interactive Naada AI Coach Q&A.
 */
export default function PitchMonitor({ style, activeSongTitle = 'Ninda Nena Rathriye' }) {
  const [instrument, setInstrument] = useState('VOCAL');
  const [syncState, setSyncState] = useState('idle'); // 'idle' | 'syncing' | 'synced' | 'offline'
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState(null);

  const handleRemoteSessionContext = useCallback((ctx) => {
    if (ctx && ctx.instrument) {
      const upper = String(ctx.instrument).toUpperCase();
      if (upper === 'VOCAL' || upper === 'VIOLIN' || upper === 'GUITAR') {
        setInstrument(upper);
      }
    }
  }, []);

  const stream = usePitchStream({
    instrument,
    onSessionContext: handleRemoteSessionContext,
  });

  const resolvedDeviceId = stream.deviceId || 'esp32-naada-01';

  const syncSessionContext = useCallback(
    async (nextInstrument, songTitle = activeSongTitle) => {
      setSyncState('syncing');
      try {
        const res = await fetch(IOT_SESSION_CONTEXT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: resolvedDeviceId,
            instrument: nextInstrument,
            songTitle,
          }),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        setSyncState('synced');
      } catch (_) {
        setSyncState('offline');
      }
    },
    [resolvedDeviceId, activeSongTitle],
  );

  // Hydrate / sync default song context on mount so Button 2 knows what song is active
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(IOT_SESSION_CONTEXT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'esp32-naada-01',
            instrument: 'VOCAL',
            songTitle: activeSongTitle,
          }),
        });
        if (active && res.ok) {
          const data = await res.json();
          if (data?.instrument) {
            setInstrument(String(data.instrument).toUpperCase());
          }
          setSyncState('synced');
        }
      } catch (_) {
        if (active) setSyncState('idle');
      }
    })();
    return () => {
      active = false;
    };
  }, [activeSongTitle]);

  const handleSelectInstrument = useCallback(
    (nextInstrument) => {
      setInstrument(nextInstrument);
      setAskError(null);
      syncSessionContext(nextInstrument, activeSongTitle);
    },
    [syncSessionContext, activeSongTitle],
  );

  const handleAskCoach = useCallback(
    async ({ mode, userQuestion }) => {
      const q = String(userQuestion || '').trim();
      if (!q || asking) return;
      setAsking(true);
      setAskError(null);

      try {
        const res = await fetch(COACH_ASK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            instrument,
            songTitle: activeSongTitle,
            userQuestion: q,
            deviceId: resolvedDeviceId,
          }),
        });

        if (!res.ok) {
          throw new Error(`Coach returned HTTP ${res.status}`);
        }

        const data = await res.json();
        stream.prependCoachItem({
          ...data,
          swara: data?.pitchSummary?.latestSwara || stream.live?.swara || '--',
          detectedHz: data?.pitchSummary?.latestDetectedHz ?? stream.live?.detectedHz ?? null,
          cents: data?.pitchSummary?.latestCents ?? stream.live?.cents ?? null,
          status: data?.pitchSummary?.latestStatus || stream.live?.status || 'IN_TUNE',
          instrument: data?.instrument || instrument,
          mode: data?.mode || mode,
          songTitle: data?.matchedSongTitle || data?.songTitle || activeSongTitle,
          userQuestion: q,
          timestamp: data?.timestamp || Date.now(),
        });
      } catch (err) {
        setAskError(
          err?.message
            ? `Could not reach Naada Coach (${err.message}). Check your API gateway connection.`
            : 'Could not reach Naada Coach right now.',
        );
      } finally {
        setAsking(false);
      }
    },
    [asking, instrument, activeSongTitle, resolvedDeviceId, stream],
  );

  const activeInstMeta = INSTRUMENTS.find((item) => item.key === instrument) || INSTRUMENTS[0];

  return (
    <View style={[styles.section, style]}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Pitch Practice Monitor</Text>
        <View style={[styles.activeBadge, { borderColor: `${activeInstMeta.accent}66`, backgroundColor: `${activeInstMeta.accent}18` }]}>
          <Text style={styles.activeBadgeIcon}>{activeInstMeta.icon}</Text>
          <Text style={[styles.activeBadgeText, { color: activeInstMeta.accent }]}>
            {activeInstMeta.label.toUpperCase()}
          </Text>
        </View>
      </View>

      <View style={styles.body}>
        {/* Instrument Selector Pill Bar */}
        <View style={styles.selectorCard}>
          <View style={styles.selectorTop}>
            <Text style={styles.selectorLabel}>PRACTICE INSTRUMENT</Text>
            <Text style={styles.selectorStatus} numberOfLines={1}>
              {syncState === 'syncing'
                ? 'Syncing...'
                : syncState === 'synced'
                  ? `Synced · ${activeSongTitle}`
                  : activeSongTitle}
            </Text>
          </View>
          <View style={styles.pillBar} accessibilityRole="radiogroup" accessibilityLabel="Select practice instrument">
            {INSTRUMENTS.map((opt) => {
              const selected = opt.key === instrument;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[
                    styles.pill,
                    selected && {
                      backgroundColor: `${opt.accent}22`,
                      borderColor: opt.accent,
                    },
                  ]}
                  onPress={() => handleSelectInstrument(opt.key)}
                  activeOpacity={0.8}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                >
                  <Text style={styles.pillIcon}>{opt.icon}</Text>
                  <Text style={[styles.pillText, selected && { color: opt.accent, fontWeight: '800' }]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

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
        <AiCoachFeed
          feed={stream.feed}
          onClear={stream.clearFeed}
          instrument={instrument}
          songTitle={activeSongTitle}
          onAsk={handleAskCoach}
          asking={asking}
          askError={askError}
        />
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
    marginBottom: 14,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: COLORS.text,
  },
  activeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: 1,
  },
  activeBadgeIcon: {
    fontSize: 12,
    marginRight: 5,
  },
  activeBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  body: {
    paddingHorizontal: 20,
  },
  selectorCard: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    marginBottom: 14,
  },
  selectorTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  selectorLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textDim,
    letterSpacing: 1,
  },
  selectorStatus: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontFamily: MONO_FONT,
    flexShrink: 1,
    marginLeft: 10,
  },
  pillBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.cardInner,
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: '#252525',
  },
  pill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'transparent',
    marginHorizontal: 2,
  },
  pillIcon: {
    fontSize: 14,
    marginRight: 5,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
});
