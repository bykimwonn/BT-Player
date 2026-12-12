import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { StageVisualizer } from '../visualizer/StageVisualizer';
import { WaveformScrubber } from '../components/WaveformScrubber';
import { RotaryKnob } from '../components/RotaryKnob';
import { usePlayer } from '../stores/playerStore';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';
import { ensureVisualizer } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';

/**
 * Full-screen 3D Stage — kinetic disc + terrain + ribbon behind the transport.
 * Gyro tilt, waveform scrubber, A-B loop, sleep timer, Musungo badge.
 */
export default function StageScreen() {
  const router = useRouter();
  const { current, playing, positionMs, durationMs, shuffle, repeatMode, sleepRemainingMs, abLoopA, abLoopB } =
    usePlayer();
  const preset = useSettings((s) => s.activePreset);
  const volume = useSettings((s) => s.volumePercent);
  const setSetting = useSettings((s) => s.set);
  const [sleepMenu, setSleepMenu] = useState(false);

  useEffect(() => {
    void ensureVisualizer();
  }, []);

  const musungo = preset === 'musungo';

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <StageVisualizer active />

      <SafeAreaView style={styles.ui} edges={['top', 'bottom', 'left', 'right']}>
        {/* top chrome */}
        <Animated.View entering={FadeIn.duration(300)} style={styles.topBar}>
          <Pressable style={styles.iconBtn} onPress={() => router.back()} hitSlop={10}>
            <Ionicons name="chevron-down" size={20} color={colors.text} />
          </Pressable>
          <View style={styles.titleBox}>
            <Text numberOfLines={1} style={styles.title}>
              {current?.title ?? 'NO TRACK'}
            </Text>
            <Text numberOfLines={1} style={styles.artist}>
              {current?.artist ?? '—'}
            </Text>
          </View>
          {musungo ? (
            <Animated.View entering={FadeIn} style={styles.musungoBadge}>
              <Text style={styles.musungoText}>MUSUNGO DSP TUNED</Text>
            </Animated.View>
          ) : null}
          <Pressable style={styles.iconBtn} onPress={() => router.push('/dsp')} hitSlop={10}>
            <Ionicons name="options-outline" size={19} color={colors.cyan} />
          </Pressable>
        </Animated.View>

        <View style={styles.spacer} />

        {/* transport + waveform */}
        <Animated.View entering={FadeInDownSafe()} exiting={FadeOut} style={styles.deck}>
          <View style={styles.deckInner}>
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

            <View style={styles.transport}>
              <Pressable
                hitSlop={8}
                onPress={() => btPlayer.setShuffle(!shuffle)}
                style={[styles.tBtn, shuffle && styles.tBtnOn]}
              >
                <Ionicons name="shuffle" size={17} color={shuffle ? colors.cyan : colors.textDim} />
              </Pressable>
              <Pressable hitSlop={8} onPress={() => btPlayer.previous()} style={styles.tBtn}>
                <Ionicons name="play-skip-back" size={22} color={colors.text} />
              </Pressable>
              <Pressable onPress={() => btPlayer.togglePlay()} style={styles.playBtn}>
                <Ionicons name={playing ? 'pause' : 'play'} size={30} color={colors.bg} />
              </Pressable>
              <Pressable hitSlop={8} onPress={() => btPlayer.next()} style={styles.tBtn}>
                <Ionicons name="play-skip-forward" size={22} color={colors.text} />
              </Pressable>
              <Pressable
                hitSlop={8}
                onPress={() => btPlayer.setRepeatMode((repeatMode + 1) % 3)}
                style={[styles.tBtn, repeatMode > 0 && styles.tBtnOn]}
              >
                <Ionicons
                  name={repeatMode === 2 ? 'repeat' : 'repeat'}
                  size={17}
                  color={repeatMode > 0 ? colors.cyan : colors.textDim}
                />
                {repeatMode === 2 ? <Text style={styles.repeatOne}>1</Text> : null}
              </Pressable>
            </View>

            <View style={styles.knobsRow}>
              <RotaryKnob
                label="VOLUME"
                value={volume}
                onChange={(v) => {
                  setSetting('volumePercent', v);
                  btPlayer.setVolume(v);
                }}
                color={colors.cyan}
                size={72}
              />
              <View style={styles.sleepBox}>
                <Pressable style={styles.sleepBtn} onPress={() => setSleepMenu((m) => !m)}>
                  <Ionicons name="moon-outline" size={14} color={colors.accent} />
                  <Text style={styles.sleepText}>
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
              <View style={styles.knobSpacer} />
            </View>
          </View>
        </Animated.View>
      </SafeAreaView>
    </View>
  );
}

function FadeInDownSafe() {
  return FadeIn.duration(320);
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
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 8 },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBox: { flex: 1 },
  title: { fontFamily: fonts.display, fontSize: 16, color: colors.text },
  artist: { fontFamily: fonts.monoRegular, fontSize: 10.5, color: colors.textDim, marginTop: 1 },
  musungoBadge: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  musungoText: { fontFamily: fonts.mono, fontSize: 8.5, letterSpacing: 1.2, color: colors.accent },
  spacer: { flex: 1 },
  deck: { paddingHorizontal: 14, paddingBottom: 10 },
  deckInner: {
    backgroundColor: colors.glass,
    borderColor: colors.glassBorder,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 14,
    gap: 14,
  },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
  tBtn: { padding: 8, alignItems: 'center', justifyContent: 'center' },
  tBtnOn: {
    backgroundColor: colors.cyanSoft,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cyan,
  },
  repeatOne: { fontFamily: fonts.mono, fontSize: 8, color: colors.cyan, marginTop: -4 },
  playBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.accent,
    shadowOpacity: 0.5,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  knobsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6 },
  knobSpacer: { width: 84 },
  sleepBox: { alignItems: 'center', gap: 6 },
  sleepBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  sleepText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.2, color: colors.accent },
  sleepMenu: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'hidden',
  },
  sleepItem: { paddingHorizontal: 16, paddingVertical: 8 },
  sleepItemText: { fontFamily: fonts.mono, fontSize: 11, color: colors.text },
});
