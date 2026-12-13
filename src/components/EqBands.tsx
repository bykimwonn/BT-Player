import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { colors, fonts } from '../theme';
import { EQ_LABELS } from '../stores/settingsStore';

type Props = {
  gains: number[]; // 10 × dB (−12…+12)
  onChange: (index: number, gain: number) => void;
  disabled?: boolean;
};

const TRACK_H = 132;

function Band({ label, gain, disabled, onCommit }: { label: string; gain: number; disabled?: boolean; onCommit: (g: number) => void }) {
  const value = useSharedValue(gain);
  const thumbY = useSharedValue(((12 - gain) / 24) * TRACK_H);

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

/** 10-band EQ rack — drag each fader, ±12 dB. */
export function EqBands({ gains, onChange, disabled }: Props) {
  // Corrupted persisted state must never take the render down: pad to 10 bands.
  const list: number[] = Array.isArray(gains) && gains.length >= 10 ? gains : new Array(10).fill(0);
  return (
    <View style={styles.rack}>
      {list.map((g, i) => (
        <Band
          key={EQ_LABELS[i]}
          label={EQ_LABELS[i]}
          gain={g}
          disabled={disabled}
          onCommit={(v) => onChange(i, v)}
        />
      ))}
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
  gain: { fontFamily: fonts.monoRegular, fontSize: 8, color: colors.textDim },
  label: { fontFamily: fonts.mono, fontSize: 7, color: colors.textFaint, letterSpacing: 0.5 },
});
