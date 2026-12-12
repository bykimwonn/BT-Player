import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { colors, fonts, radius } from '../theme';
import { getWaveform } from '../services/waveformCache';

type Props = {
  uri: string | null;
  positionMs: number;
  durationMs: number;
  abLoopA?: number;
  abLoopB?: number;
  onSeek: (ms: number) => void;
  onSetAB?: (a: number, b: number | null) => void;
};

const BARS = 120;

/**
 * Waveform scrubber: native PCM RMS bars, draggable playhead, A-B loop
 * markers (tap the A/B chips to set, tap again to clear).
 */
export function WaveformScrubber({ uri, positionMs, durationMs, abLoopA = -1, abLoopB = -1, onSeek, onSetAB }: Props) {
  const [bars, setBars] = useState<number[] | null>(null);
  const [error, setError] = useState(false);
  const [abArm, setAbArm] = useState<'none' | 'a'>('none');
  const progress = useSharedValue(durationMs > 0 ? positionMs / durationMs : 0);
  const dragging = useSharedValue(false);
  const dragProgress = useSharedValue(0);

  useEffect(() => {
    let alive = true;
    if (!uri) {
      setBars(null);
      return;
    }
    setBars(null);
    setError(false);
    getWaveform(uri, BARS)
      .then((b) => {
        if (!alive) return;
        setBars(b);
        if (b.every((v) => v === 0)) setError(true);
      })
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [uri]);

  useEffect(() => {
    if (!dragging.value) {
      progress.value = withTiming(durationMs > 0 ? positionMs / durationMs : 0, { duration: 180 });
    }
  }, [positionMs, durationMs, dragging, progress]);

  const seekFromGesture = (p: number) => {
    onSeek(Math.max(0, Math.min(1, p)) * durationMs);
  };

  const pan = Gesture.Pan()
    .onBegin(() => {
      dragging.value = true;
    })
    .onUpdate((e) => {
      // width comes from the view layout captured on JS side
      dragProgress.value = Math.max(0, Math.min(1, lastWidth.value > 0 ? e.x / lastWidth.value : 0));
    })
    .onEnd(() => {
      runOnJS(seekFromGesture)(dragProgress.value);
      dragging.value = false;
    })
    .onFinalize(() => {
      dragging.value = false;
    });

  const playheadStyle = useAnimatedStyle(() => {
    const p = dragging.value ? dragProgress.value : progress.value;
    return { left: `${p * 100}%` };
  });

  const handleAB = () => {
    if (!onSetAB) return;
    if (abArm === 'none') {
      setAbArm('a');
      onSetAB(positionMs, null);
    } else {
      const b = Math.max(positionMs, (abLoopA ?? 0) + 1000);
      onSetAB(abLoopA ?? positionMs, b);
      setAbArm('none');
    }
  };

  const clearAB = () => {
    setAbArm('none');
    onSetAB?.(-1, null);
  };

  const progressPct = durationMs > 0 ? positionMs / durationMs : 0;

  return (
    <View style={styles.wrap}>
      <View style={styles.metaRow}>
        <Text style={styles.time}>{fmt(positionMs)}</Text>
        <View style={styles.abRow}>
          <Pressable
            onPress={handleAB}
            style={[styles.abChip, (abLoopA >= 0 || abArm === 'a') && styles.abChipActive]}
          >
            <Text style={styles.abText}>{abArm === 'a' ? 'SET B…' : 'A'}</Text>
          </Pressable>
          {abLoopA >= 0 && abLoopB >= 0 ? (
            <Pressable onPress={clearAB} style={[styles.abChip, styles.abChipActive]}>
              <Text style={styles.abText}>A–B ✓</Text>
            </Pressable>
          ) : null}
        </View>
        <Text style={styles.time}>{fmt(durationMs)}</Text>
      </View>

      <GestureDetector gesture={pan}>
        <View
          style={styles.bars}
          onLayout={(e) => {
            lastWidth.value = e.nativeEvent.layout.width;
          }}
        >
          {bars === null ? (
            <View style={styles.loading}>
              {error ? (
                <Text style={styles.errText}>WAVEFORM UNAVAILABLE</Text>
              ) : (
                <ActivityIndicator color={colors.accent} size="small" />
              )}
            </View>
          ) : (
            bars.map((v, i) => {
              const passed = i / bars.length <= progressPct;
              return (
                <View
                  key={i}
                  style={[
                    styles.bar,
                    {
                      height: `${Math.max(6, v)}%`,
                      backgroundColor: passed ? colors.accent : colors.surfaceRaised,
                    },
                  ]}
                />
              );
            })
          )}
          {abLoopA >= 0 && durationMs > 0 ? (
            <View style={[styles.marker, { left: `${(abLoopA / durationMs) * 100}%` }]} />
          ) : null}
          {abLoopB >= 0 && durationMs > 0 ? (
            <View style={[styles.markerB, { left: `${(abLoopB / durationMs) * 100}%` }]} />
          ) : null}
          <Animated.View style={[styles.playhead, playheadStyle]} />
        </View>
      </GestureDetector>
    </View>
  );
}

const lastWidth = { value: 1 } as { value: number };

function fmt(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export { fmt };

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  time: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim },
  abRow: { flexDirection: 'row', gap: 6 },
  abChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
  },
  abChipActive: { borderColor: colors.cyan, backgroundColor: colors.cyanSoft },
  abText: { fontFamily: fonts.mono, fontSize: 9, color: colors.cyan, letterSpacing: 1 },
  bars: {
    height: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 6,
    overflow: 'hidden',
    position: 'relative',
  },
  bar: { flex: 1, borderRadius: 1, minWidth: 1 },
  loading: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  errText: { fontFamily: fonts.mono, fontSize: 9, color: colors.textFaint, letterSpacing: 1.5 },
  playhead: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: colors.cyan,
    marginLeft: -1,
  },
  marker: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: colors.success,
    opacity: 0.8,
  },
  markerB: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: colors.warn,
    opacity: 0.8,
  },
});
