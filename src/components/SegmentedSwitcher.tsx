import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { colors, fonts } from '../theme';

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
  // NO flex:1 here — flexBasis:0 in an auto-height parent collapses the row to
  // zero height and the 46px track overflows down onto the workspace toolbar.
  wrap: { paddingHorizontal: 6 },
  track: {
    flexDirection: 'row',
    height: 46,
    position: 'relative',
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  seg: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  label: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    letterSpacing: 1.6,
    color: colors.textDim,
  },
  labelActive: { color: colors.accent },
  indicator: {
    position: 'absolute',
    bottom: 0,
    height: 2.5,
    width: `${100 / SEGMENTS.length}%`,
    borderRadius: 2,
    backgroundColor: colors.accent,
  },
});
