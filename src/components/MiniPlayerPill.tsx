import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { colors, fonts, radius } from '../theme';
import { usePlayer } from '../stores/playerStore';
import { btPlayer } from '../native/btPlayer';

/**
 * Floating glassmorphic mini-player pill. Visible whenever a track is loaded,
 * collapses to the bottom edge, tap → Stage.
 */
export function MiniPlayerPill() {
  const router = useRouter();
  const { current, playing, positionMs, durationMs } = usePlayer();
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
          <View style={styles.disc}>
            <Ionicons name="musical-notes" size={14} color={colors.bg} />
          </View>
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
  title: { color: colors.text, fontFamily: fonts.bodyMedium, fontSize: 13 },
  artist: { color: colors.textDim, fontFamily: fonts.monoRegular, fontSize: 10 },
  btn: { padding: 4 },
});
