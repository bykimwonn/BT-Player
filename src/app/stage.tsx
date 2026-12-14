import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { StageVisualizer } from '../visualizer/StageVisualizer';
import { WaveformScrubber } from '../components/WaveformScrubber';
import { usePlayer } from '../stores/playerStore';
import { getLyrics, activeLineIndex, type LyricsPayload } from '../services/lyrics';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';
import { ensureVisualizer } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';

/**
 * STAGE MODE — portrait, per the chosen redesign:
 * translucent top bar · STAGE MODE display · FFT bars + ribbon over a floor
 * glow · circular transport · pill row (EQ / VOLUME / SLEEP / SHARE).
 * Keeps lyrics, viz-mode cycling, waveform A-B scrubbing and sleep timer.
 */
export default function StageScreen() {
  const router = useRouter();
  const { current, playing, positionMs, durationMs, shuffle, repeatMode, sleepRemainingMs, abLoopA, abLoopB } =
    usePlayer();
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

  const lyricIdx = lyrics?.synced ? activeLineIndex(lyrics.lines, positionMs) : -1;

  useEffect(() => {
    if (!lyricsOpen || lyricIdx < 0) return;
    const y = Math.max(0, lyricIdx * 34 - 70);
    lyricsScrollRef.current?.scrollTo({ y, animated: true });
  }, [lyricIdx, lyricsOpen]);
  const preset = useSettings((s) => s.activePreset);
  const volume = useSettings((s) => s.volumePercent);
  const setSetting = useSettings((s) => s.set);
  const vizMode = useSettings((s) => s.vizMode);
  const [sleepMenu, setSleepMenu] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const volTrackW = useRef(1);

  useEffect(() => {
    void ensureVisualizer();
  }, []);

  const musungo = preset === 'musungo';

  const applyVolume = (fraction: number) => {
    const v = Math.round(Math.max(0, Math.min(1, fraction)) * 150);
    setSetting('volumePercent', v);
    btPlayer.setVolume(v);
  };

  const shareTrack = () => {
    const msg = `${current?.title ?? 'BT Player'}${current?.artist ? ` — ${current.artist}` : ''}`;
    void Share.share({ message: msg }).catch(() => {});
  };

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <StageVisualizer active />

      <SafeAreaView style={styles.ui} edges={['top', 'bottom', 'left', 'right']}>
        {/* translucent top bar — back · centered title/artist · lyrics/viz */}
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
          <Pressable
            style={[styles.iconBtn, vizMode !== 'full' && styles.iconBtnOn]}
            hitSlop={10}
            onPress={() => {
              const order = (['full', 'disc', 'terrain', 'ribbon'] as const);
              const next = order[(order.indexOf(vizMode) + 1) % order.length];
              setSetting('vizMode', next);
            }}
          >
            <Ionicons name="color-filter-outline" size={18} color={vizMode !== 'full' ? colors.accent : colors.textDim} />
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
                      disabled={!lyrics.synced}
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
              {lyrics
                ? `${lyrics.source.toUpperCase()} · ${lyrics.synced ? 'SYNCED · TAP LINE TO SEEK' : 'PLAIN TEXT · NOT SYNCED'}`
                : 'LRCLIB · OFFLINE CACHE'}
            </Text>
          </Animated.View>
        ) : (
          <View style={styles.spacer} />
        )}

        {/* floor glow strip — implies the mock's wet-floor reflection */}
        {!lyricsOpen ? <View style={styles.floorGlow} pointerEvents="none" /> : null}

        {/* scrub row — shuffle · waveform · repeat */}
        <Animated.View entering={FadeIn.duration(320)} style={styles.scrubRow}>
          <Pressable
            hitSlop={8}
            onPress={() => btPlayer.setShuffle(!shuffle)}
            style={[styles.scrubSideBtn, shuffle && styles.scrubSideBtnOn]}
          >
            <Ionicons name="shuffle" size={16} color={shuffle ? colors.accent : colors.textDim} />
          </Pressable>
          <View style={styles.scrubCenter}>
            <WaveformScrubber
              uri={current?.uri ?? null}
              positionMs={positionMs}
              durationMs={durationMs}
              abLoopA={abLoopA}
              abLoopB={abLoopB}
              onSeek={(ms) => btPlayer.seekTo(ms)}
              onSetAB={(a, b) => {
                if (a < 0) btPlayer.clearABLoop();
                else if (b != null) btPlayer.setABLoop(a, b);
                else btPlayer.setABLoop(a, a + 1000);
              }}
            />
          </View>
          <Pressable
            hitSlop={8}
            onPress={() => btPlayer.setRepeatMode((repeatMode + 1) % 3)}
            style={[styles.scrubSideBtn, repeatMode > 0 && styles.scrubSideBtnOn]}
          >
            <Ionicons name="repeat" size={16} color={repeatMode > 0 ? colors.accent : colors.textDim} />
            {repeatMode === 2 ? <Text style={styles.repeatOne}>1</Text> : null}
          </Pressable>
        </Animated.View>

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

        {/* volume slider (toggled by the VOLUME pill) */}
        {volumeOpen ? (
          <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} style={styles.volRow}>
            <Ionicons name="volume-low" size={15} color={colors.textDim} />
            <Pressable
              style={styles.volTrack}
              onLayout={(e) => {
                volTrackW.current = e.nativeEvent.layout.width || 1;
              }}
              onPress={(e) => applyVolume(e.nativeEvent.locationX / volTrackW.current)}
            >
              <View style={[styles.volFill, { width: `${Math.min(100, (volume / 150) * 100)}%` }]} />
            </Pressable>
            <Text style={styles.volVal}>{volume}%</Text>
          </Animated.View>
        ) : null}

        {/* pill row — EQ · VOLUME · SLEEP · SHARE */}
        <Animated.View entering={FadeIn.duration(340)} style={styles.pillsRow}>
          <Pressable style={styles.pill} onPress={() => router.push('/dsp')}>
            <Ionicons name="options-outline" size={15} color={colors.text} />
            <Text style={styles.pillText}>EQ</Text>
          </Pressable>
          <Pressable
            style={[styles.pill, volumeOpen && styles.pillOn]}
            onPress={() => setVolumeOpen((v) => !v)}
          >
            <Ionicons name="volume-high-outline" size={15} color={volumeOpen ? colors.accent : colors.text} />
            <Text style={[styles.pillText, volumeOpen && styles.pillTextOn]}>VOLUME</Text>
          </Pressable>
          <View style={styles.sleepBox}>
            <Pressable
              style={[styles.pill, (sleepMenu || sleepRemainingMs >= 0) && styles.pillOn]}
              onPress={() => setSleepMenu((m) => !m)}
            >
              <Ionicons name="moon-outline" size={15} color={sleepRemainingMs >= 0 ? colors.accent : colors.text} />
              <Text style={[styles.pillText, sleepRemainingMs >= 0 && styles.pillTextOn]}>
                {sleepRemainingMs >= 0 ? fmtHms(sleepRemainingMs) : 'SLEEP'}
              </Text>
            </Pressable>
            {sleepMenu ? (
              <View style={styles.sleepMenu}>
                {[15, 30, 60].map((m) => (
                  <Pressable
                    key={m}
                    style={styles.sleepItem}
                    onPress={() => {
                      btPlayer.setSleepTimer(m * 60);
                      setSleepMenu(false);
                    }}
                  >
                    <Text style={styles.sleepItemText}>{m}m</Text>
                  </Pressable>
                ))}
                <Pressable
                  style={styles.sleepItem}
                  onPress={() => {
                    btPlayer.clearSleepTimer();
                    setSleepMenu(false);
                  }}
                >
                  <Text style={[styles.sleepItemText, { color: colors.danger }]}>OFF</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
          <Pressable style={styles.pill} onPress={shareTrack}>
            <Ionicons name="share-outline" size={15} color={colors.text} />
            <Text style={styles.pillText}>SHARE</Text>
          </Pressable>
        </Animated.View>
      </SafeAreaView>
    </View>
  );
}

function fmtHms(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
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
  floorGlow: {
    height: 64,
    marginHorizontal: 40,
    marginBottom: -18,
    borderRadius: 60,
    backgroundColor: 'rgba(255, 107, 0, 0.10)',
  },

  /* ── scrub row ── */
  scrubRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14 },
  scrubCenter: { flex: 1 },
  scrubSideBtn: { padding: 9, alignItems: 'center', justifyContent: 'center' },
  scrubSideBtnOn: {
    backgroundColor: colors.accentSoft,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  repeatOne: { fontFamily: fonts.mono, fontSize: 8, color: colors.accent, marginTop: -3 },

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

  /* ── volume ── */
  volRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 26,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  volTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceRaised, overflow: 'hidden' },
  volFill: { height: 6, borderRadius: 3, backgroundColor: colors.accent },
  volVal: { fontFamily: fonts.mono, fontSize: 10.5, letterSpacing: 1, color: colors.textDim, width: 42, textAlign: 'right' },

  /* ── pills ── */
  pillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 15,
    paddingVertical: 11,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(18, 20, 26, 0.92)',
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  pillOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  pillText: { fontFamily: fonts.bodyMedium, fontSize: 12, letterSpacing: 1.2, color: colors.text },
  pillTextOn: { color: colors.accent },
  sleepBox: { position: 'relative' },
  sleepMenu: {
    position: 'absolute',
    bottom: '110%',
    left: 0,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'hidden',
    zIndex: 30,
  },
  sleepItem: { paddingHorizontal: 18, paddingVertical: 9 },
  sleepItemText: { fontFamily: fonts.mono, fontSize: 11, color: colors.text },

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
