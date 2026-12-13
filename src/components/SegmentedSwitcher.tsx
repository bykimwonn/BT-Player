import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { colors, fonts, radius } from '../theme';

export type Workspace = 'MUSIC' | 'VIDEO' | 'FEED';
const SEGMENTS: Workspace[] = ['MUSIC', 'VIDEO', 'FEED'];

type Props = {
  value: Workspace;
  onChange: (w: Workspace) => void;
};

/** Top segmented switcher: [ MUSIC | VIDEO | FEED ] with a sliding cyan underline. */
export function SegmentedSwitcher({ value, onChange }: Props) {
  const index = SEGMENTS.indexOf(value);
  const progress = useSharedValue(index);

  useEffect(() => {
    progress.value = withSpring(index, { damping: 18, stiffness: 220, mass: 0.7 });
  }, [index, progress]);

  // Spring-driven capsule that slides under the active label.
  const indicatorStyle = useAnimatedStyle(() => ({
    left: `${(progress.value * 100) / SEGMENTS.length}%`,
  }));

  return (
    <View style={styles.wrap}>
      <View style={styles.track}>
        {SEGMENTS.map((seg) => (
          <Pressable key={seg} style={styles.seg} onPress={() => onChange(seg)} hitSlop={6}>
            <Text style={[styles.label, value === seg && styles.labelActive]}>{seg}</Text>
          </Pressable>
        ))}
        <Animated.View style={[styles.indicator, indicatorStyle]} pointerEvents="none" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: 12 },
  track: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    height: 38,
    position: 'relative',
    overflow: 'hidden',
  },
  seg: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  label: {
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 1.4,
    color: colors.textDim,
  },
  labelActive: { color: colors.accent, letterSpacing: 1.8 },
  indicator: {
    position: 'absolute',
    top: 3,
    bottom: 3,
    width: `${100 / SEGMENTS.length}%`,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: 'rgba(255, 107, 0, 0.55)',
  },
});
