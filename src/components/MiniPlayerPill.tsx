import React, { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { colors, fonts, radius } from '../theme';
import { usePlayer } from '../stores/playerStore';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';

/**
 * Floating mini-player card — thumbnail, title/artist, prev · big play · next.
 * Tap the card → Stage. Matches the home redesign mock.
 */
export function MiniPlayerPill() {
  const router = useRouter();
  const { current, playing, positionMs, durationMs } = usePlayer();
  const musungo = useSettings((s) => s.activePreset === 'musungo');
  const [art, setArt] = useState<string | null>(null);

  const uri = current?.uri;
  useEffect(() => {
    let alive = true;
    setArt(null);
    if (!uri) return;
    btPlayer
      .getAlbumArt(uri)
      .then((a) => {
        if (alive) setArt(a);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [uri]);

  if (!current?.uri) return null;

  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  const title = current.title || 'Unknown';
  const artist = current.artist || '';

  return (
    <Pressable style={styles.wrap} onPress={() => router.push('/stage')}>
      <View style={styles.pill}>
        <View style={styles.row}>
          {art ? (
            <Image source={{ uri: art }} style={styles.art} resizeMode="cover" />
          ) : (
            <View style={[styles.art, styles.artFallback]}>
              <Ionicons name="musical-notes" size={18} color={colors.bg} />
            </View>
          )}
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
              btPlayer.previous();
            }}
            style={styles.skipBtn}
          >
            <Ionicons name="play-skip-back" size={19} color={colors.textDim} />
          </Pressable>
          <Pressable
            hitSlop={10}
            onPress={(e) => {
              e.stopPropagation?.();
              btPlayer.togglePlay();
            }}
            style={styles.playBtn}
          >
            <Ionicons name={playing ? 'pause' : 'play'} size={23} color={colors.text} />
          </Pressable>
          <Pressable
            hitSlop={10}
            onPress={(e) => {
              e.stopPropagation?.();
              btPlayer.next();
            }}
            style={styles.skipBtn}
          >
            <Ionicons name="play-skip-forward" size={19} color={colors.textDim} />
          </Pressable>
        </View>
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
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
    left: 14,
    right: 14,
    bottom: 16,
    zIndex: 40,
  },
  pill: {
    backgroundColor: colors.surface,
    borderColor: colors.hairline,
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 11, gap: 8 },
  art: { width: 46, height: 46, borderRadius: 10, backgroundColor: colors.surfaceRaised },
  artFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent },
  meta: { flex: 1, marginRight: 4 },
  skipBtn: { padding: 6 },
  playBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: { height: 2, backgroundColor: colors.surfaceRaised },
  progressFill: { height: 2, backgroundColor: colors.accent },
  dspPill: {
    flexDirection: 'row',
    alignSelf: 'center',
    alignItems: 'center',
    gap: 6,
    marginTop: 7,
    marginBottom: 8,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  dspDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.accent },
  dspPillText: { fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 1.1, color: colors.accent },
  title: { color: colors.text, fontFamily: fonts.bodyBold, fontSize: 15 },
  artist: { color: colors.textDim, fontFamily: fonts.body, fontSize: 12, marginTop: 1 },
});
