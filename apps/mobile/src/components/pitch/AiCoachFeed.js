import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Animated, TouchableOpacity } from 'react-native';
import { COLORS, MONO_FONT, formatCents, formatClock, formatHz, getStatusMeta } from './pitchTheme';

const COLLAPSED_COUNT = 3;

function FeedCard({ item, isLatest }) {
  const enter = useRef(new Animated.Value(0)).current;
  const meta = getStatusMeta(item.status);

  useEffect(() => {
    Animated.timing(enter, { toValue: 1, duration: 380, useNativeDriver: true }).start();
  }, [enter]);

  return (
    <Animated.View
      style={[
        styles.card,
        isLatest && styles.cardLatest,
        {
          opacity: enter,
          transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [-12, 0] }) }],
        },
      ]}
    >
      <View style={[styles.accent, { backgroundColor: meta.color }]} />
      <View style={styles.cardBody}>
        <View style={styles.cardTop}>
          <Text style={styles.time}>{formatClock(item.receivedAt)}</Text>
          <View style={styles.chips}>
            {item.isDemo && (
              <View style={styles.demoChip}>
                <Text style={styles.demoChipText}>DEMO</Text>
              </View>
            )}
            <View style={[styles.statusChip, { backgroundColor: meta.tint, borderColor: meta.border }]}>
              <Text style={[styles.statusChipText, { color: meta.color }]}>{meta.label}</Text>
            </View>
          </View>
        </View>

        <View style={styles.sungRow}>
          <Text style={styles.sungLabel}>Sung </Text>
          <Text style={[styles.sungSwara, { color: meta.color }]}>{item.swara}</Text>
          <Text style={styles.sungMeta}>
            {'  ·  '}
            {formatHz(item.detectedHz)} Hz{'  ·  '}
            {formatCents(item.cents)}
          </Text>
        </View>

        {!!item.oledTip && (
          <View style={styles.oled}>
            <Text style={styles.oledText} numberOfLines={1}>
              {item.oledTip}
            </Text>
          </View>
        )}

        <Text style={styles.feedback}>{item.fullFeedback}</Text>
      </View>
    </Animated.View>
  );
}

/**
 * AiCoachFeed — coaching cards from the Render NLU engine (Button 2 on the ESP32-S3).
 */
export default function AiCoachFeed({ feed, onClear }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? feed : feed.slice(0, COLLAPSED_COUNT);
  const hidden = feed.length - visible.length;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View style={styles.iconBox}>
            <Text style={styles.icon}>🤖</Text>
          </View>
          <View>
            <Text style={styles.title}>Naada AI Coach</Text>
            <Text style={styles.subtitle}>Press Button 2 on your device for a tip</Text>
          </View>
        </View>
        {feed.length > 0 && (
          <TouchableOpacity onPress={onClear} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={styles.clear}>Clear</Text>
          </TouchableOpacity>
        )}
      </View>

      {feed.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No coaching yet</Text>
          <Text style={styles.emptyHint}>
            Hold a swara and press Button 2 — your AI feedback will appear here in real time.
          </Text>
        </View>
      ) : (
        <>
          {visible.map((item, idx) => (
            <FeedCard key={item.id} item={item} isLatest={idx === 0} />
          ))}
          {(hidden > 0 || expanded) && feed.length > COLLAPSED_COUNT && (
            <TouchableOpacity style={styles.moreBtn} onPress={() => setExpanded((v) => !v)} activeOpacity={0.8}>
              <Text style={styles.moreText}>{expanded ? 'Show less' : `Show ${hidden} more`}</Text>
            </TouchableOpacity>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#30183b',
    borderWidth: 1,
    borderColor: '#4a2559',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  icon: {
    fontSize: 18,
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
  clear: {
    fontSize: 13,
    color: COLORS.lavender,
    fontWeight: '600',
  },
  card: {
    flexDirection: 'row',
    backgroundColor: COLORS.cardInner,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#262626',
    marginBottom: 10,
    overflow: 'hidden',
  },
  cardLatest: {
    borderColor: '#4a2559',
  },
  accent: {
    width: 3,
  },
  cardBody: {
    flex: 1,
    padding: 12,
  },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  time: {
    fontSize: 11,
    color: COLORS.textDim,
    fontFamily: MONO_FONT,
  },
  chips: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  demoChip: {
    backgroundColor: '#30183b',
    borderColor: '#4a2559',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginRight: 6,
  },
  demoChipText: {
    fontSize: 9,
    fontWeight: 'bold',
    color: COLORS.violet,
    letterSpacing: 0.8,
  },
  statusChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  statusChipText: {
    fontSize: 9,
    fontWeight: 'bold',
    letterSpacing: 0.8,
  },
  sungRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    marginBottom: 8,
  },
  sungLabel: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  sungSwara: {
    fontSize: 18,
    fontWeight: '900',
  },
  sungMeta: {
    fontSize: 12,
    color: COLORS.textMuted,
    fontFamily: MONO_FONT,
  },
  oled: {
    backgroundColor: '#000',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#1a3a42',
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginBottom: 8,
  },
  oledText: {
    fontSize: 11,
    color: COLORS.cyan,
    fontFamily: MONO_FONT,
  },
  feedback: {
    fontSize: 14,
    lineHeight: 20,
    color: COLORS.textSoft,
  },
  empty: {
    alignItems: 'center',
    paddingVertical: 18,
    paddingHorizontal: 10,
    backgroundColor: COLORS.cardInner,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#262626',
  },
  emptyText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  emptyHint: {
    fontSize: 12,
    color: COLORS.textDim,
    marginTop: 4,
    textAlign: 'center',
    lineHeight: 17,
  },
  moreBtn: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  moreText: {
    fontSize: 13,
    color: COLORS.lavender,
    fontWeight: '600',
  },
});
