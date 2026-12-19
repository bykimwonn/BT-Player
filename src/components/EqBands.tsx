import React, { useEffect, useMemo, useState } from 'react';
import { LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { Canvas, Path, Skia, type SkPath } from '@shopify/react-native-skia';
import { colors, fonts } from '../theme';
import { EQ_LABELS } from '../stores/settingsStore';

type Props = {
  gains: number[]; // 10 × dB (−12…+12)
  onChange: (index: number, gain: number) => void;
  disabled?: boolean;
};

const TRACK_H = 132;
const PAD_X = 8; // must match styles.rack paddingHorizontal
const PAD_Y = 14; // must match styles.rack paddingTop
const BAND_W = 30; // must match styles.band width

/** Catmull-Rom spline through the 10 band points, expressed as cubic beziers. */
function buildSpline(gains: number[], rackWidth: number): SkPath | null {
  if (rackWidth <= PAD_X * 2 + BAND_W * 10) return null;
  const gap = (rackWidth - PAD_X * 2 - BAND_W * 10) / 9;
  const pts = gains.map((g, i) => {
    // Persisted presets can hold strings — coerce or Skia gets NaN/strings.
    const raw = Number(g);
    const gv = Number.isFinite(raw) ? raw : 0;
    return {
      x: PAD_X + i * (BAND_W + gap) + BAND_W / 2,
      y: PAD_Y + ((12 - Math.max(-12, Math.min(12, gv))) / 24) * TRACK_H,
    };
  });
  const path = Skia.PathBuilder.Make();
  path.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    path.cubicTo(
      p1.x + (p2.x - p0.x) / 6,
      p1.y + (p2.y - p0.y) / 6,
      p2.x - (p3.x - p1.x) / 6,
      p2.y - (p3.y - p1.y) / 6,
      p2.x,
      p2.y,
    );
  }
  return path.build();
}

function Band({ label, gain, disabled, onCommit }: { label: string; gain: number; disabled?: boolean; onCommit: (g: number) => void }) {
  const value = useSharedValue(gain);
  const thumbY = useSharedValue(((12 - gain) / 24) * TRACK_H);

  useEffect(() => {
    value.value = gain;
    thumbY.value = ((12 - gain) / 24) * TRACK_H;
  }, [gain, thumbY, value]);

  const clamp = (v: number) => Math.max(-12, Math.min(12, v));

  const pan = Gesture.Pan()
    .enabled(!disabled)
    .onBegin(() => {
      value.value = gain;
      thumbY.value = ((12 - gain) / 24) * TRACK_H;
    })
    .onUpdate((e) => {
      const next = clamp(gain - (e.translationY / TRACK_H) * 24);
      thumbY.value = ((12 - next) / 24) * TRACK_H;
      runOnJS(onCommit)(Math.round(next * 10) / 10);
    });

  const thumbStyle = useAnimatedStyle(() => ({ top: thumbY.value - 8 }));
  const fillStyle = useAnimatedStyle(() => {
    const zeroTop = TRACK_H / 2;
    const top = Math.min(thumbY.value, zeroTop);
    const height = Math.abs(zeroTop - thumbY.value);
    return { top, height };
  });

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.band}>
        <View style={[styles.track, disabled && styles.trackDisabled]}>
          <View style={styles.zeroLine} />
          <Animated.View
            style={[
              styles.fill,
              { backgroundColor: gain >= 0 ? colors.accent : colors.cyan },
              fillStyle,
            ]}
          />
          <Animated.View
            style={[
              styles.thumb,
              { borderColor: gain >= 0 ? colors.accent : colors.cyan },
              thumbStyle,
            ]}
          />
        </View>
        <Text style={styles.gain}>{gain > 0 ? `+${gain.toFixed(1)}` : gain.toFixed(1)}</Text>
        <Text style={styles.label}>{label}</Text>
      </View>
    </GestureDetector>
  );
}

/** 10-band EQ rack — drag each fader, ±12 dB, with a live spline over the faders. */
export function EqBands({ gains, onChange, disabled }: Props) {
  // Corrupted persisted state must never take the render down: pad to 10 bands.
  const list: number[] = Array.isArray(gains) && gains.length >= 10 ? gains : new Array(10).fill(0);
  const [rackW, setRackW] = useState(0);
  const spline = useMemo(() => buildSpline(list, rackW), [list, rackW]);

  const onRackLayout = (e: LayoutChangeEvent) => setRackW(e.nativeEvent.layout.width);

  return (
    <View style={styles.rack} onLayout={onRackLayout}>
      {list.map((g, i) => (
        <Band
          key={EQ_LABELS[i]}
          label={EQ_LABELS[i]}
          gain={g}
          disabled={disabled}
          onCommit={(v) => onChange(i, v)}
        />
      ))}
      {spline && rackW > 0 ? (
        <View style={styles.splineLayer} pointerEvents="none">
          <Canvas style={styles.splineCanvas}>
            <Path path={spline} style="stroke" strokeWidth={2} color={colors.accent} opacity={0.92} />
            <Path path={spline} style="stroke" strokeWidth={5} color={colors.accent} opacity={0.14} />
          </Canvas>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  rack: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingVertical: 14,
    paddingHorizontal: 8,
  },
  band: { alignItems: 'center', width: 30, gap: 4 },
  track: {
    width: 6,
    height: TRACK_H,
    backgroundColor: colors.bg,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: colors.hairline,
    position: 'relative',
  },
  trackDisabled: { opacity: 0.4 },
  zeroLine: {
    position: 'absolute',
    top: TRACK_H / 2 - 0.5,
    left: -3,
    right: -3,
    height: 1,
    backgroundColor: colors.textFaint,
  },
  fill: { position: 'absolute', left: 0, right: 0, borderRadius: 3, opacity: 0.35 },
  thumb: {
    position: 'absolute',
    left: -6,
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
    backgroundColor: colors.surfaceRaised,
  },
  splineLayer: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  splineCanvas: {
    flex: 1,
  },
  gain: { fontFamily: fonts.monoRegular, fontSize: 8, color: colors.textDim },
  label: { fontFamily: fonts.mono, fontSize: 7, color: colors.textFaint, letterSpacing: 0.5 },
});
