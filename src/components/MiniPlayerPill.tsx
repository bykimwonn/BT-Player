import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { colors, fonts, radius } from '../theme';
import { usePlayer } from '../stores/playerStore';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';

/**
 * Floating glassmorphic mini-player pill. Visible whenever a track is loaded,
 * collapses to the bottom edge, tap → Stage.
 */
export function MiniPlayerPill() {
  const router = useRouter();
  const { current, playing, positionMs, durationMs } = usePlayer();
  const musungo = useSettings((s) => s.activePreset === 'musungo');

  // §2: the disc spins while audio plays and freezes in place on pause.
  const spin = useSharedValue(0);
  useEffect(() => {
    if (playing) {
      spin.value = withRepeat(withTiming(1, { duration: 3600, easing: Easing.linear }), -1, false);
    } else {
      cancelAnimation(spin);
    }
    return () => cancelAnimation(spin);
  }, [playing, spin]);
  const discStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.value * 360}deg` }],
  }));

  if (!current?.uri) return null;

  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  const title = current.title || 'Unknown';
  const artist = current.artist || '';

  return (
    <Pressable style={styles.wrap} onPress={() => router.push('/stage')}>
      <View style={styles.pill}>
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
        </View>
        <View style={styles.row}>
          <Animated.View style={[styles.disc, discStyle]}>
            <Ionicons name="musical-notes" size={14} color={colors.bg} />
          </Animated.View>
          <View style={styles.meta}>
            <Text numberOfLines={1} style={styles.title}>
              {title}
            </Text>
            <Text numberOfLines={1} style={styles.artist}>
              {artist}
            </Text>
          </View>
          <Pressable
            hitSlop={10}
            onPress={(e) => {
              e.stopPropagation?.();
              btPlayer.togglePlay();
            }}
            style={styles.btn}
          >
            <Ionicons name={playing ? 'pause' : 'play'} size={18} color={colors.accent} />
          </Pressable>
          <Pressable
            hitSlop={10}
            onPress={(e) => {
              e.stopPropagation?.();
              btPlayer.next();
            }}
            style={styles.btn}
          >
            <Ionicons name="play-skip-forward" size={16} color={colors.text} />
          </Pressable>
        </View>
        {musungo ? (
          <View style={styles.dspPill}>
            <View style={styles.dspDot} />
            <Text style={styles.dspPillText}>MUSUNGO TUNED • DSP ACTIVE</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 18,
    zIndex: 40,
  },
  pill: {
    backgroundColor: colors.glass,
    borderColor: colors.glassBorder,
    borderWidth: 1,
    borderRadius: radius.pill,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  progressTrack: { height: 2, backgroundColor: colors.surfaceRaised },
  progressFill: { height: 2, backgroundColor: colors.accent },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 8, gap: 10 },
  disc: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: { flex: 1 },
  dspPill: {
    flexDirection: 'row',
    alignSelf: 'center',
    alignItems: 'center',
    gap: 6,
    marginBottom: 7,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255, 107, 0, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255, 107, 0, 0.45)',
  },
  dspDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.accent },
  dspPillText: { fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 1.1, color: colors.accent },
  title: { color: colors.text, fontFamily: fonts.bodyMedium, fontSize: 13 },
  artist: { color: colors.textDim, fontFamily: fonts.monoRegular, fontSize: 10 },
  btn: { padding: 4 },
});
