import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, PanResponder, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { FadeIn } from 'react-native-reanimated';
import { StageVisualizer } from '../visualizer/StageVisualizer';
import { usePlayer } from '../stores/playerStore';
import { getLyrics, activeLineIndex, type LyricsPayload } from '../services/lyrics';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';
import { ensureVisualizer } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';

/**
 * STAGE MODE — exactly the chosen redesign (portrait):
 * translucent top bar · STAGE MODE display · FFT bars + ribbon over a floor
 * glow · circular transport · EQ + SHARE pills.
 * Lyrics live behind the top-right button; viz mode / sleep / volume moved to
 * Settings so the stage stays clean.
 */
export default function StageScreen() {
  const router = useRouter();
  const {
    current,
    playing,
    positionMs,
    durationMs,
    shuffle,
    repeatMode,
    sleepRemainingMs,
    queue,
    index,
    abLoopA,
    abLoopB,
  } = usePlayer();
  // A→B loop: A lives here until B is set — native only loops when BOTH ends
  // exist, so a lone A must never reach setABLoop(a, 0).
  const [abLocal, setAbLocal] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);
  const defaultSleepMinutes = useSettings((s) => s.defaultSleepMinutes);
  const setSetting = useSettings((s) => s.set);
  const [sleepMinutes, setSleepMinutes] = useState(defaultSleepMinutes || 30);
  const abActive = abLoopA > 0 && abLoopB > 0;
  const onPressAb = () => {
    if (abActive) {
      void btPlayer.clearABLoop();
      setAbLocal(0);
      return;
    }
    if (abLocal <= 0) {
      setAbLocal(positionMs);
      return;
    }
    if (positionMs > abLocal + 500) {
      void btPlayer.setABLoop(abLocal, positionMs);
      setAbLocal(0);
    } else {
      setAbLocal(0);
    }
  };
  const favorites = useSettings((s) => s.favorites);
  const toggleFavorite = useSettings((s) => s.toggleFavorite);

  // ── timeline: drag to seek (PanResponder — no extra deps) ──
  const posRef = useRef(0);
  const durRef = useRef(0);
  const barWRef = useRef(1);
  const startFxRef = useRef(0);
  const [scrubPct, setScrubPct] = useState<number | null>(null);
  useEffect(() => {
    posRef.current = positionMs;
  }, [positionMs]);
  useEffect(() => {
    durRef.current = durationMs;
  }, [durationMs]);
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  // live scrub value for the release handler without recreating the responder
  const scrubPctRef = useRef<number | null>(null);
  useEffect(() => {
    scrubPctRef.current = scrubPct;
  }, [scrubPct]);
  const panResponder = useMemo(
    () =>
      // Refs are read only inside gesture callbacks (never during render) —
      // the compiler can't see that through PanResponder.create.
      // eslint-disable-next-line react-hooks/refs
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (e) => {
          startFxRef.current = clamp01(e.nativeEvent.locationX / Math.max(1, barWRef.current));
          setScrubPct(startFxRef.current);
        },
        onPanResponderMove: (_, gs) => {
          setScrubPct(clamp01(startFxRef.current + gs.dx / Math.max(1, barWRef.current)));
        },
        onPanResponderRelease: () => {
          const fx = scrubPctRef.current;
          setScrubPct(null);
          const dur = durRef.current;
          if (dur > 0 && fx != null) void btPlayer.seekTo(Math.max(0, Math.min(dur, fx * dur)));
        },
        onPanResponderTerminate: () => setScrubPct(null),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const fmtT = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  };
  const shownPct = scrubPct ?? (durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0);
  const currentId = current?.id ?? '';
  // ENGINE 3: LYRICS karaoke panel (LRCLIB / sibling .lrc / offline cache)
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [lyrics, setLyrics] = useState<LyricsPayload | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const lyricsScrollRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const trackKey = current?.id ?? '';

  useEffect(() => {
    if (!lyricsOpen || !current?.id) {
      setLyrics(null);
      return;
    }
    let alive = true;
    setLyricsLoading(true);
    void getLyrics({
      id: current.id,
      uri: current.uri ?? '',
      title: current.title ?? '',
      artist: current.artist ?? '',
      durationMs: current.durationMs || durationMs || 0,
    })
      .then((res) => {
        if (alive) setLyrics(res);
      })
      .catch(() => {
        if (alive) setLyrics(null);
      })
      .finally(() => {
        if (alive) setLyricsLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lyricsOpen, trackKey]);

  const lyricIdx = lyrics ? activeLineIndex(lyrics.lines, positionMs) : -1;

  useEffect(() => {
    if (!lyricsOpen || lyricIdx < 0) return;
    const y = Math.max(0, lyricIdx * 34 - 70);
    lyricsScrollRef.current?.scrollTo({ y, animated: true });
  }, [lyricIdx, lyricsOpen]);
  const preset = useSettings((s) => s.activePreset);

  useEffect(() => {
    void ensureVisualizer();
  }, []);

  const musungo = preset === 'musungo';

  const shareTrack = () => {
    const msg = `${current?.title ?? 'BT Player'}${current?.artist ? ` — ${current.artist}` : ''}`;
    void Share.share({ message: msg }).catch(() => {});
  };

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <StageVisualizer active />

      <SafeAreaView style={styles.ui} edges={['top', 'bottom', 'left', 'right']}>
        {/* translucent top bar — back · centered title/artist · lyrics */}
        <Animated.View entering={FadeIn.duration(300)} style={styles.topBar}>
          <Pressable style={styles.iconBtn} onPress={() => router.back()} hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </Pressable>
          <View style={styles.titleBox}>
            <Text numberOfLines={1} style={styles.title}>
              {(current?.title ?? 'NO TRACK').toUpperCase()}
            </Text>
            <Text numberOfLines={1} style={styles.artist}>
              {(current?.artist ?? '—').toUpperCase()}
            </Text>
            <View style={styles.grabber} />
          </View>
          <Pressable
            style={[styles.iconBtn, lyricsOpen && styles.iconBtnOn]}
            onPress={() => setLyricsOpen((v) => !v)}
            hitSlop={10}
          >
            <Ionicons name="text" size={18} color={lyricsOpen ? colors.accent : colors.textDim} />
          </Pressable>
        </Animated.View>

        {/* STAGE MODE display — hidden while lyrics take the stage */}
        {!lyricsOpen ? (
          <Animated.View entering={FadeIn.duration(320)} style={styles.brandBlock}>
            <Text style={styles.brandTitle}>
              <Text style={styles.brandTitleA}>STAGE </Text>
              <Text style={styles.brandTitleB}>MODE</Text>
            </Text>
            <View style={styles.brandRuleRow}>
              <View style={styles.brandRuleL} />
              <Text style={styles.brandTag}>{musungo ? 'MUSUNGO TUNED · FEEL THE MUSIC' : 'FEEL THE MUSIC'}</Text>
              <View style={styles.brandRuleR} />
            </View>
          </Animated.View>
        ) : null}

        {lyricsOpen ? (
          <Animated.View entering={FadeIn.duration(220)} style={styles.lyricsPanel}>
            {lyricsLoading ? (
              <Text style={styles.lyricsStatus}>FETCHING LYRICS…</Text>
            ) : !lyrics || lyrics.lines.length === 0 ? (
              <Text style={styles.lyricsStatus}>NO SYNCED LYRICS FOUND</Text>
            ) : (
              <ScrollView
                ref={lyricsScrollRef}
                style={styles.lyricsScroll}
                contentContainerStyle={styles.lyricsContent}
                showsVerticalScrollIndicator={false}
              >
                {lyrics.lines.map((ln, i) => {
                  const active = i === lyricIdx;
                  return (
                    <Pressable
                      key={`${ln.timeMs}-${i}`}
                      style={styles.lyricsLine}
                      onPress={() => btPlayer.seekTo(ln.timeMs)}
                    >
                      <Text style={[styles.lyricsText, active && styles.lyricsTextActive]} numberOfLines={2}>
                        {ln.text}
                      </Text>
                    </Pressable>
                  );
                })}
                <View style={{ height: 120 }} />
              </ScrollView>
            )}
            <Text style={styles.lyricsSource}>
              {lyrics ? `${lyrics.source.toUpperCase()} · TAP LINE TO SEEK` : 'LRCLIB · OFFLINE CACHE'}
            </Text>
          </Animated.View>
        ) : (
          <View style={styles.spacer} />
        )}

        {/* timeline — drag to seek */}
        <Animated.View entering={FadeIn.duration(340)} style={styles.timelineWrap}>
          <Text style={styles.timeText}>{fmtT(scrubPct != null ? shownPct * durationMs : positionMs)}</Text>
          <View
            style={styles.timelineHit}
            onLayout={(e) => {
              barWRef.current = e.nativeEvent.layout.width;
            }}
            {...panResponder.panHandlers}
          >
            <View style={styles.timelineTrack}>
              <View style={[styles.timelineFill, { width: `${shownPct * 100}%` }]} />
              <View style={[styles.timelineThumb, { left: `${shownPct * 100}%` }]} />
            </View>
          </View>
          <Text style={styles.timeText}>{fmtT(durationMs)}</Text>
        </Animated.View>

        {queue.length > 1 ? (
          <Text style={styles.nextUp} numberOfLines={1}>
            NEXT: {queue[(index + 1) % queue.length]?.title ?? '—'}
          </Text>
        ) : null}

        {/* circular transport — prev · big play · next */}
        <Animated.View entering={FadeIn.duration(340)} style={styles.transport}>
          <Pressable hitSlop={8} onPress={() => btPlayer.previous()} style={styles.sideBtn}>
            <Ionicons name="play-skip-back" size={26} color={colors.text} />
          </Pressable>
          <Pressable onPress={() => btPlayer.togglePlay()} style={styles.playBtn}>
            <Ionicons name={playing ? 'pause' : 'play'} size={40} color={colors.text} />
          </Pressable>
          <Pressable hitSlop={8} onPress={() => btPlayer.next()} style={styles.sideBtn}>
            <Ionicons name="play-skip-forward" size={26} color={colors.text} />
          </Pressable>
        </Animated.View>

        {/* pills — EQ · SHARE (per the chosen mock) */}
        <Animated.View entering={FadeIn.duration(340)} style={styles.pillsRow}>
          <Pressable style={styles.pill} onPress={() => router.push('/dsp')}>
            <Ionicons name="options-outline" size={15} color={colors.text} />
            <Text style={styles.pillText}>EQ</Text>
          </Pressable>
          <Pressable style={styles.pill} onPress={shareTrack}>
            <Ionicons name="share-outline" size={15} color={colors.text} />
            <Text style={styles.pillText}>SHARE</Text>
          </Pressable>
        </Animated.View>

        {/* options row — shuffle · repeat · favorite · sleep */}
        <Animated.View entering={FadeIn.duration(340)} style={[styles.pillsRow, { paddingBottom: 14 }]}>
          <Pressable
            style={[styles.pill, shuffle && styles.pillOn]}
            onPress={() => void btPlayer.setShuffle(!shuffle)}
          >
            <Ionicons name="shuffle" size={15} color={shuffle ? colors.accent : colors.text} />
            <Text style={[styles.pillText, shuffle && { color: colors.accent }]}>SHUFFLE</Text>
          </Pressable>
          <Pressable
            style={[styles.pill, repeatMode > 0 && styles.pillOn]}
            onPress={() => void btPlayer.setRepeatMode((repeatMode + 1) % 3)}
          >
            <Ionicons
              name={repeatMode === 2 ? 'repeat' : 'repeat-outline'}
              size={15}
              color={repeatMode > 0 ? colors.accent : colors.text}
            />
            <Text style={[styles.pillText, repeatMode > 0 && { color: colors.accent }]}>
              {repeatMode === 0 ? 'REPEAT' : repeatMode === 1 ? 'ALL' : 'ONE'}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.pill, !!favorites[currentId] && styles.pillOn]}
            onPress={() => currentId && toggleFavorite(currentId)}
          >
            <Ionicons
              name={favorites[currentId] ? 'heart' : 'heart-outline'}
              size={15}
              color={favorites[currentId] ? colors.accent : colors.text}
            />
            <Text style={[styles.pillText, favorites[currentId] && { color: colors.accent }]}>
              HEART
            </Text>
          </Pressable>
          <Pressable
            style={[styles.pill, sleepRemainingMs > 0 && styles.pillOn]}
            onPress={() => {
              if (sleepRemainingMs > 0) void btPlayer.clearSleepTimer();
              else {
                setSleepMinutes(defaultSleepMinutes || 30);
                setSleepOpen(true);
              }
            }}
          >
            <Ionicons
              name="timer-outline"
              size={15}
              color={sleepRemainingMs > 0 ? colors.accent : colors.text}
            />
            <Text style={[styles.pillText, sleepRemainingMs > 0 && { color: colors.accent }]}>
              {sleepRemainingMs > 0 ? `${Math.ceil(sleepRemainingMs / 60_000)}M` : 'SLEEP'}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.pill, (abActive || abLocal > 0) && styles.pillOn]}
            onPress={onPressAb}
            onLongPress={() => {
              void btPlayer.clearABLoop();
              setAbLocal(0);
            }}
          >
            <Text
              style={[styles.pillText, (abActive || abLocal > 0) && { color: colors.accent }]}
            >
              {abActive ? 'A→B' : abLocal > 0 ? `A ${fmtT(abLocal)}` : 'A-B'}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.pill, queueOpen && styles.pillOn]}
            onPress={() => setQueueOpen(true)}
          >
            <Ionicons
              name="list-outline"
              size={15}
              color={queueOpen ? colors.accent : colors.text}
            />
            <Text style={[styles.pillText, queueOpen && { color: colors.accent }]}>QUEUE</Text>
          </Pressable>
        </Animated.View>

        {/* queue drawer — jump · remove · see what's next */}
        {queueOpen ? (
          <Modal visible animationType="slide" transparent onRequestClose={() => setQueueOpen(false)}>
            <Pressable style={styles.queueBackdrop} onPress={() => setQueueOpen(false)}>
              <Pressable style={styles.queueCard} onPress={() => {}}>
                <View style={styles.queueHead}>
                  <Text style={styles.queueHeading}>UP NEXT · {queue.length} TRACKS</Text>
                  <Pressable hitSlop={8} onPress={() => setQueueOpen(false)}>
                    <Ionicons name="close" size={22} color={colors.textDim} />
                  </Pressable>
                </View>
                <ScrollView style={{ maxHeight: 440 }}>
                  {queue.map((q, i) => (
                    <View
                      key={`${q.id}-${i}`}
                      style={[styles.queueRow, i === index && styles.queueRowCurrent]}
                    >
                      <Pressable
                        style={styles.queueMain}
                        onPress={() => {
                          void btPlayer.setQueue(queue, i, 0);
                          setQueueOpen(false);
                        }}
                      >
                        <Text
                          style={[styles.queueIdx, i === index && { color: colors.accent }]}
                        >
                          {i + 1}
                        </Text>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.queueTitleText} numberOfLines={1}>
                            {q.title}
                          </Text>
                          <Text style={styles.queueSub} numberOfLines={1}>
                            {q.artist}
                          </Text>
                        </View>
                        {i === index ? (
                          <Ionicons name="volume-medium" size={16} color={colors.accent} />
                        ) : null}
                      </Pressable>
                      <Pressable
                        hitSlop={6}
                        onPress={() => {
                          if (queue.length <= 1) return;
                          void btPlayer.removeQueueItem(i);
                          usePlayer
                            .getState()
                            .setQueue(queue.filter((_, j) => j !== i));
                        }}
                      >
                        <Ionicons name="remove-circle-outline" size={20} color={colors.danger} />
                      </Pressable>
                    </View>
                  ))}
                </ScrollView>
              </Pressable>
            </Pressable>
          </Modal>
        ) : null}

        {sleepOpen ? (
          <Modal visible animationType="fade" transparent onRequestClose={() => setSleepOpen(false)}>
            <Pressable style={styles.queueBackdrop} onPress={() => setSleepOpen(false)}>
              <Pressable style={styles.queueCard} onPress={() => {}}>
                <View style={styles.queueHead}>
                  <Text style={styles.queueHeading}>AUTO STOP TIMER</Text>
                  <Pressable hitSlop={8} onPress={() => setSleepOpen(false)}>
                    <Ionicons name="close" size={22} color={colors.textDim} />
                  </Pressable>
                </View>
                <Text style={styles.sleepHint}>
                  PAUSE MUSIC AFTER THE SELECTED TIME
                </Text>
                <View style={styles.sleepOptions}>
                  {[5, 10, 15, 30, 45, 60, 90, 120].map((minutes) => (
                    <Pressable
                      key={minutes}
                      style={[styles.sleepOption, sleepMinutes === minutes && styles.pillOn]}
                      onPress={() => setSleepMinutes(minutes)}
                    >
                      <Text
                        style={[
                          styles.sleepOptionText,
                          sleepMinutes === minutes && { color: colors.accent },
                        ]}
                      >
                        {minutes < 60 ? `${minutes} MIN` : `${minutes / 60} H`}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <Pressable
                  style={styles.sleepStart}
                  onPress={() => {
                    setSetting('defaultSleepMinutes', sleepMinutes);
                    void btPlayer.setSleepTimer(sleepMinutes * 60);
                    setSleepOpen(false);
                  }}
                >
                  <Text style={styles.sleepStartText}>START · {sleepMinutes} MIN</Text>
                </Pressable>
              </Pressable>
            </Pressable>
          </Modal>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  ui: { flex: 1, justifyContent: 'space-between' },

  /* ── top bar ── */
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: 'rgba(8, 9, 12, 0.78)',
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnOn: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  titleBox: { flex: 1, alignItems: 'center', gap: 2 },
  title: { fontFamily: fonts.bodyBold, fontSize: 14.5, letterSpacing: 1.4, color: colors.text },
  artist: { fontFamily: fonts.bodyMedium, fontSize: 11, letterSpacing: 2, color: colors.accent },
  grabber: { width: 42, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.16)', marginTop: 5 },

  /* ── STAGE MODE display ── */
  brandBlock: { alignItems: 'center', paddingTop: 26, gap: 10 },
  brandTitle: { fontFamily: fonts.bodyBold, fontSize: 42, letterSpacing: 1.5 },
  brandTitleA: { color: '#C9CED8' },
  brandTitleB: { color: colors.accent },
  brandRuleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandRuleL: { width: 44, height: 2, borderRadius: 1, backgroundColor: colors.accent },
  brandRuleR: { width: 44, height: 2, borderRadius: 1, backgroundColor: colors.textFaint },
  brandTag: {
    fontFamily: fonts.bodyMedium,
    fontSize: 11,
    letterSpacing: 4,
    color: colors.textDim,
  },

  spacer: { flex: 1 },

  /* ── transport ── */
  transport: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 30,
    paddingVertical: 10,
  },
  sideBtn: {
    width: 62,
    height: 62,
    borderRadius: 31,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.26)',
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  playBtn: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.accent,
    shadowOpacity: 0.55,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },

  /* ── pills ── */
  timelineWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 22,
    paddingBottom: 14,
  },
  timelineHit: { flex: 1, paddingVertical: 10, justifyContent: 'center' },
  timelineTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.14)',
    justifyContent: 'center',
  },
  timelineFill: {
    position: 'absolute',
    left: 0,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.accent,
  },
  timelineThumb: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.accent,
    marginLeft: -6,
  },
  timeText: { fontFamily: fonts.mono, fontSize: 10.5, color: colors.textDim, minWidth: 34, textAlign: 'center' },
  pillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    rowGap: 10,
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  pillOn: { borderColor: colors.accent, backgroundColor: 'rgba(255,107,0,0.12)' },
  nextUp: {
    fontFamily: fonts.monoRegular,
    fontSize: 10,
    letterSpacing: 1.2,
    color: colors.textFaint,
    textAlign: 'center',
    paddingBottom: 10,
    paddingHorizontal: 30,
  },
  queueBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 7, 9, 0.88)',
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  queueCard: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
  },
  queueHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  queueHeading: { fontFamily: fonts.mono, fontSize: 11.5, letterSpacing: 1.6, color: colors.text },
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
    paddingVertical: 4,
  },
  queueRowCurrent: { backgroundColor: 'rgba(255,107,0,0.08)', borderRadius: 8 },
  queueMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  queueIdx: { fontFamily: fonts.mono, fontSize: 11, color: colors.textFaint, width: 22, textAlign: 'center' },
  queueTitleText: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  queueSub: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textFaint, marginTop: 2 },
  sleepHint: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textFaint, marginBottom: 12 },
  sleepOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sleepOption: {
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sleepOptionText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 0.8, color: colors.textDim },
  sleepStart: {
    marginTop: 14,
    backgroundColor: colors.accent,
    alignItems: 'center',
    borderRadius: radius.md,
    paddingVertical: 12,
  },
  sleepStartText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1, color: colors.bg },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(18, 20, 26, 0.92)',
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  pillText: { fontFamily: fonts.bodyMedium, fontSize: 13, letterSpacing: 1.4, color: colors.text },

  /* ── lyrics ── */
  lyricsPanel: {
    marginHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: 'rgba(10,12,16,0.88)',
    borderWidth: 1,
    borderColor: colors.glassBorder,
    maxHeight: 260,
    overflow: 'hidden',
  },
  lyricsScroll: { flexGrow: 0 },
  lyricsContent: { paddingTop: 12, paddingBottom: 4 },
  lyricsLine: {
    height: 34,
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  lyricsText: {
    color: colors.textDim,
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 18,
    textAlign: 'center',
  },
  lyricsTextActive: {
    color: colors.accent,
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    textShadowColor: colors.accent,
    textShadowRadius: 10,
    textShadowOffset: { width: 0, height: 0 },
  },
  lyricsStatus: {
    color: colors.textFaint,
    fontFamily: fonts.monoRegular,
    fontSize: 11,
    letterSpacing: 1.4,
    textAlign: 'center',
    paddingVertical: 26,
  },
  lyricsSource: {
    color: colors.textFaint,
    fontFamily: fonts.monoRegular,
    fontSize: 9,
    letterSpacing: 1.6,
    textAlign: 'center',
    paddingBottom: 8,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
});
