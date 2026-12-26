import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  Animated,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { COLORS, MONO_FONT, formatCents, formatClock, formatHz, getStatusMeta } from './pitchTheme';

const COLLAPSED_COUNT = 3;

const INSTRUMENT_BADGE_META = {
  VOCAL: { label: 'VOCAL', icon: '🎤', color: COLORS.cyan, tint: 'rgba(0,229,255,0.14)', border: 'rgba(0,229,255,0.45)' },
  VIOLIN: { label: 'VIOLIN', icon: '🎻', color: COLORS.violet, tint: 'rgba(192,116,255,0.16)', border: 'rgba(192,116,255,0.45)' },
  GUITAR: { label: 'GUITAR', icon: '🎸', color: '#f59e0b', tint: 'rgba(245,158,11,0.16)', border: 'rgba(245,158,11,0.45)' },
};

const QUICK_ACTIONS = [
  {
    key: 'song-meaning',
    label: 'Meaning of this song',
    mode: 'SONG_MEANING',
    question: 'What is the meaning of this song?',
  },
  {
    key: 'fix-last-note',
    label: 'How to fix my last note',
    mode: 'PLAY_QA',
    question: 'How do I fix my last note based on my pitch?',
  },
  {
    key: 'fret-finger-guide',
    label: 'Fret/finger guide for Sa–Pa',
    mode: 'PLAY_QA',
    question: 'Give me a fret/finger guide for Sa-Pa.',
  },
];

function inferMode(text) {
  const lower = String(text || '').toLowerCase();
  if (lower.includes('meaning') || lower.includes('about this song') || lower.includes('lyrics meaning') || lower.includes('තේරුම')) {
    return 'SONG_MEANING';
  }
  return 'PLAY_QA';
}

function FeedCard({ item, isLatest }) {
  const enter = useRef(new Animated.Value(0)).current;
  const meta = getStatusMeta(item.status);
  const instKey = String(item.instrument || 'VOCAL').toUpperCase();
  const instMeta = INSTRUMENT_BADGE_META[instKey] || INSTRUMENT_BADGE_META.VOCAL;
  const isQaMode = item.mode === 'SONG_MEANING' || item.mode === 'PLAY_QA';
  const modeLabel = item.mode === 'SONG_MEANING' ? 'SONG MEANING' : item.mode === 'PLAY_QA' ? 'COACH Q&A' : null;
  const coachingText = item.detailedCoaching || item.fullFeedback || item.oledTip || '';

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
      <View style={[styles.accent, { backgroundColor: isQaMode ? instMeta.color : meta.color }]} />
      <View style={styles.cardBody}>
        <View style={styles.cardTop}>
          <Text style={styles.time}>{formatClock(item.receivedAt)}</Text>
          <View style={styles.chips}>
            {item.isDemo && (
              <View style={styles.demoChip}>
                <Text style={styles.demoChipText}>DEMO</Text>
              </View>
            )}
            <View
              style={[
                styles.instrumentChip,
                { backgroundColor: instMeta.tint, borderColor: instMeta.border },
              ]}
            >
              <Text style={[styles.instrumentChipText, { color: instMeta.color }]}>
                {instMeta.icon} {instMeta.label}
              </Text>
            </View>
            {modeLabel ? (
              <View style={styles.modeChip}>
                <Text style={styles.modeChipText}>{modeLabel}</Text>
              </View>
            ) : (
              <View style={[styles.statusChip, { backgroundColor: meta.tint, borderColor: meta.border }]}>
                <Text style={[styles.statusChipText, { color: meta.color }]}>{meta.label}</Text>
              </View>
            )}
          </View>
        </View>

        {!!item.userQuestion && (
          <Text style={styles.questionEcho} numberOfLines={2}>
            You asked: {item.userQuestion}
          </Text>
        )}

        {!isQaMode && (
          <View style={styles.sungRow}>
            <Text style={styles.sungLabel}>Note </Text>
            <Text style={[styles.sungSwara, { color: meta.color }]}>{item.swara}</Text>
            <Text style={styles.sungMeta}>
              {'  ·  '}
              {formatHz(item.detectedHz)} Hz{'  ·  '}
              {formatCents(item.cents)}
            </Text>
          </View>
        )}

        {!!item.oledTip && (
          <View style={styles.oled}>
            <Text style={styles.oledText} numberOfLines={1}>
              {item.oledTip}
            </Text>
          </View>
        )}

        <Text style={styles.feedback}>{coachingText}</Text>

        {!!item.nextExercise && (
          <View style={styles.drillChip}>
            <Text style={styles.drillLabel}>NEXT DRILL</Text>
            <Text style={styles.drillText}>{item.nextExercise}</Text>
          </View>
        )}
      </View>
    </Animated.View>
  );
}

/**
 * AiCoachFeed — real-time coaching feed (ESP32-S3 Button 2 + interactive Q&A chat bar).
 */
export default function AiCoachFeed({
  feed,
  onClear,
  instrument = 'VOCAL',
  songTitle,
  onAsk,
  asking = false,
  askError = null,
}) {
  const [expanded, setExpanded] = useState(false);
  const [question, setQuestion] = useState('');
  const visible = expanded ? feed : feed.slice(0, COLLAPSED_COUNT);
  const hidden = feed.length - visible.length;

  const submitFreeText = () => {
    const trimmed = question.trim();
    if (!trimmed || asking || !onAsk) return;
    setQuestion('');
    onAsk({ mode: inferMode(trimmed), userQuestion: trimmed });
  };

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View style={styles.iconBox}>
            <Text style={styles.icon}>🤖</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Naada AI Coach</Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              Press Button 2 or ask below · {instrument}
              {songTitle ? ` · ${songTitle}` : ''}
            </Text>
          </View>
        </View>
        {feed.length > 0 && (
          <TouchableOpacity onPress={onClear} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={styles.clear}>Clear</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Quick-action chips */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.quickScroll}
        contentContainerStyle={styles.quickRow}
      >
        {QUICK_ACTIONS.map((action) => (
          <TouchableOpacity
            key={action.key}
            style={[styles.quickChip, asking && styles.quickChipDisabled]}
            disabled={asking}
            activeOpacity={0.78}
            onPress={() => onAsk && onAsk({ mode: action.mode, userQuestion: action.question })}
          >
            <Text style={styles.quickChipText}>{action.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Compact "Ask Naada Coach..." input bar */}
      <View style={styles.askRow}>
        <TextInput
          style={styles.askInput}
          placeholder="Ask Naada Coach..."
          placeholderTextColor={COLORS.textDim}
          value={question}
          onChangeText={setQuestion}
          onSubmitEditing={submitFreeText}
          returnKeyType="send"
          editable={!asking}
          maxLength={300}
        />
        <TouchableOpacity
          style={[styles.askBtn, (!question.trim() || asking) && styles.askBtnDisabled]}
          disabled={!question.trim() || asking}
          onPress={submitFreeText}
          activeOpacity={0.8}
          accessibilityLabel="Send question to Naada AI Coach"
        >
          {asking ? (
            <ActivityIndicator size="small" color="#121212" />
          ) : (
            <Text style={styles.askBtnText}>➤</Text>
          )}
        </TouchableOpacity>
      </View>

      {!!askError && <Text style={styles.errorText}>{askError}</Text>}

      {feed.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No coaching yet</Text>
          <Text style={styles.emptyHint}>
            Hold a swara and press Button 2, or tap a quick prompt above to chat with Naada Coach.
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
    marginBottom: 12,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 8,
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
  quickScroll: {
    marginBottom: 10,
  },
  quickRow: {
    paddingRight: 4,
  },
  quickChip: {
    backgroundColor: '#1e1828',
    borderColor: '#452b5c',
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 11,
    paddingVertical: 6,
    marginRight: 8,
  },
  quickChipDisabled: {
    opacity: 0.5,
  },
  quickChipText: {
    fontSize: 12,
    color: COLORS.lavender,
    fontWeight: '600',
  },
  askRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  askInput: {
    flex: 1,
    height: 40,
    backgroundColor: COLORS.cardInner,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#2d2d35',
    paddingHorizontal: 14,
    color: COLORS.text,
    fontSize: 13,
  },
  askBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.cyan,
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 8,
  },
  askBtnDisabled: {
    backgroundColor: '#2a2a32',
  },
  askBtnText: {
    color: '#121212',
    fontSize: 15,
    fontWeight: 'bold',
  },
  errorText: {
    fontSize: 12,
    color: COLORS.sharp,
    marginBottom: 10,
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
    flexWrap: 'wrap',
  },
  time: {
    fontSize: 11,
    color: COLORS.textDim,
    fontFamily: MONO_FONT,
  },
  chips: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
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
  instrumentChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginRight: 6,
  },
  instrumentChipText: {
    fontSize: 9,
    fontWeight: 'bold',
    letterSpacing: 0.7,
  },
  modeChip: {
    backgroundColor: '#13272c',
    borderColor: '#224a54',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  modeChipText: {
    fontSize: 9,
    fontWeight: 'bold',
    color: COLORS.cyan,
    letterSpacing: 0.7,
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
  questionEcho: {
    fontSize: 12,
    fontStyle: 'italic',
    color: COLORS.lavender,
    marginBottom: 6,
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
  drillChip: {
    marginTop: 10,
    backgroundColor: 'rgba(16,185,129,0.10)',
    borderColor: 'rgba(16,185,129,0.40)',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  drillLabel: {
    fontSize: 9,
    fontWeight: '800',
    color: COLORS.inTuneBright,
    letterSpacing: 1,
    marginBottom: 3,
  },
  drillText: {
    fontSize: 12,
    lineHeight: 17,
    color: COLORS.text,
    fontWeight: '500',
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
