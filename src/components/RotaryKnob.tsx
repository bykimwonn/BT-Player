import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { colors, fonts } from '../theme';

type Props = {
  label: string;
  value: number; // 0–100
  onChange: (v: number) => void;
  color?: string;
  size?: number;
  unit?: string;
};

const MIN_ANGLE = -140;
const MAX_ANGLE = 140;

/**
 * Rotary knob — vertical drag rotates the cap (hardware feel), value maps to
 * the −140°…+140° sweep with a glowing arc.
 */
export function RotaryKnob({ label, value, onChange, color = colors.accent, size = 84, unit = '%' }: Props) {
  const rotation = useSharedValue((value / 100) * (MAX_ANGLE - MIN_ANGLE) + MIN_ANGLE);
  const startValue = useSharedValue(value);

  const commit = (v: number) => onChange(Math.round(Math.max(0, Math.min(100, v))));

  const pan = Gesture.Pan()
    .onBegin(() => {
      startValue.value = value;
    })
    .onUpdate((e) => {
      const delta = -e.translationY * 0.6;
      const next = Math.max(0, Math.min(100, startValue.value + delta));
      rotation.value = withSpring((next / 100) * (MAX_ANGLE - MIN_ANGLE) + MIN_ANGLE, {
        damping: 20,
        stiffness: 300,
      });
      runOnJS(commit)(next);
    });

  const capStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  const arcStyle = useAnimatedStyle(() => {
    const pct = (rotation.value - MIN_ANGLE) / (MAX_ANGLE - MIN_ANGLE);
    return {
      // arc length via strokeDashoffset on a circular border substitute
      opacity: 0.25 + pct * 0.75,
    };
  });

  const ticks = Array.from({ length: 11 });

  return (
    <GestureDetector gesture={pan}>
      <View style={[styles.wrap, { width: size + 16 }]}>
        <View style={[styles.knob, { width: size, height: size, borderRadius: size / 2 }]}>
          {ticks.map((_, i) => {
            const a = MIN_ANGLE + (i / 10) * (MAX_ANGLE - MIN_ANGLE);
            return (
              <View
                key={i}
                pointerEvents="none"
                style={[
                  styles.tick,
                  {
                    transform: [{ rotate: `${a}deg` }, { translateY: -(size / 2 + 6) }],
                  },
                ]}
              />
            );
          })}
          <Animated.View
            style={[
              styles.cap,
              {
                width: size - 18,
                height: size - 18,
                borderRadius: (size - 18) / 2,
                borderColor: color,
              },
              capStyle,
              arcStyle,
            ]}
          >
            <View style={[styles.marker, { backgroundColor: color }]} />
          </Animated.View>
        </View>
        <Text style={styles.value}>
          {Math.round(value)}
          {unit}
        </Text>
        <Text style={styles.label}>{label}</Text>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 4 },
  knob: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  tick: {
    position: 'absolute',
    width: 2,
    height: 5,
    backgroundColor: colors.textFaint,
    borderRadius: 1,
  },
  cap: {
    borderWidth: 2,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: 6,
  },
  marker: { width: 3, height: 14, borderRadius: 2 },
  value: { fontFamily: fonts.mono, fontSize: 13, color: colors.text, marginTop: 6 },
  label: { fontFamily: fonts.monoRegular, fontSize: 9, color: colors.textDim, letterSpacing: 1 },
});
