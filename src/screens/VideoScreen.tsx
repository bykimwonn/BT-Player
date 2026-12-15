import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { scanVideos } from '../services/mediaScanner';
import { btPlayer } from '../native/btPlayer';
import { useVideo, type VideoItem } from '../stores/videoStore';
import { useSettings } from '../stores/settingsStore';
import { enterGhostMode } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';
import { fmt } from '../components/WaveformScrubber';
import { useIdentify, IdentifyFab } from '../components/IdentifyFab';

type LocalVideo = VideoItem;

/** VIDEO workspace — local library + Ghost Mode entry + theater hand-off. */
export function VideoScreen() {
  const identify = useIdentify();
  const router = useRouter();
  const [videos, setVideos] = useState<LocalVideo[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const setQueue = useVideo((s) => s.setQueue);
  const ghostActive = useVideo((s) => s.ghostActive);
  const minDuration = useSettings((s) => s.minDurationSec);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      const found = await scanVideos();
      if (!alive) return;
      const items: LocalVideo[] = found
        .filter((v) => v.durationMs >= minDuration * 1000)
        .map((v) => ({ ...v, source: 'local' as const }));
      setVideos(items);
      setQueue(items, 0);
      setLoading(false);
      // Progressive thumbnails: frame-extract in small batches so rows fill
      // in with real pictures as they come (native caches each JPEG).
      const CONCURRENCY = 4;
      for (let i = 0; i < items.length; i += CONCURRENCY) {
        if (!alive) return;
        const batch = items.slice(i, i + CONCURRENCY);
        const resolved = await Promise.all(
          batch.map((v) => btPlayer.videoThumb(v.uri).catch(() => ''))
        );
        if (!alive) return;
        setThumbs((m) => {
          const next = { ...m };
          batch.forEach((v, k) => {
            if (resolved[k]) next[v.id] = resolved[k];
          });
          return next;
        });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openTheater = (index: number) => {
    setQueue(videos, index);
    router.push({ pathname: '/theater', params: { index: String(index) } });
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.toolbar}>
        <View style={styles.ghostChip}>
          <Ionicons name="headset-outline" size={13} color={colors.cyan} />
          <Text style={styles.ghostChipText}>{ghostActive ? 'GHOST MODE ACTIVE' : 'GHOST MODE READY'}</Text>
        </View>
        <Text numberOfLines={1} style={styles.hint}>
          TAP → THEATER · LONG-PRESS → GHOST
        </Text>
      </View>

      <IdentifyFab ctl={identify} bottom={24} />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.cyan} />
          <Text style={styles.centerText}>INDEXING VIDEOS…</Text>
        </View>
      ) : videos.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="videocam-outline" size={40} color={colors.textFaint} />
          <Text style={styles.centerText}>NO VIDEOS ≥ {minDuration}s FOUND</Text>
        </View>
      ) : (
        <FlashList
          data={videos}
          keyExtractor={(v) => v.id}
          contentContainerStyle={styles.listContent}
          renderItem={({ item, index }) => (
            // Plain View: entering animations strand recycled FlashList cells at
            // opacity 0 (blank gaps) — §1 layout guard.
            <View>
              <Pressable
                style={styles.card}
                onPress={() => openTheater(index)}
                onLongPress={() => {
                  enterGhostMode(item.uri, item.title, 'Local video', 0);
                  openTheater(index);
                }}
              >
                <View style={styles.thumb}>
                  {thumbs[item.id] ? (
                    <>
                      <Image source={{ uri: thumbs[item.id] }} style={styles.thumbImg} resizeMode="cover" />
                      <View style={styles.thumbBadge}>
                        <Text style={styles.thumbBadgeText}>{fmt(item.durationMs)}</Text>
                      </View>
                    </>
                  ) : (
                    <Ionicons name="play" size={18} color={colors.bg} />
                  )}
                </View>
                <View style={styles.meta}>
                  <Text numberOfLines={1} style={styles.title}>
                    {item.title}
                  </Text>
                  <Text style={styles.sub}>{fmt(item.durationMs)} · LOCAL</Text>
                </View>
                <View style={styles.ghostBtn}>
                  <Ionicons name="headset" size={15} color={colors.cyan} />
                </View>
              </Pressable>
            </View>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  ghostChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.cyanSoft,
    borderWidth: 1,
    borderColor: colors.cyan,
  },
  ghostChipText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1.2, color: colors.cyan },
  hint: {
    fontFamily: fonts.monoRegular,
    fontSize: 8,
    letterSpacing: 1,
    color: colors.textFaint,
    flexShrink: 1,
    textAlign: 'right',
  },
  listContent: { paddingHorizontal: 16, paddingBottom: 120 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    height: 84,
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  thumb: {
    width: 88,
    height: 50,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumbImg: { width: '100%', height: '100%' },
  thumbBadge: {
    position: 'absolute',
    right: 3,
    bottom: 3,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: 'rgba(0,0,0,0.75)',
  },
  thumbBadgeText: { fontFamily: fonts.mono, fontSize: 8.5, color: colors.text },
  meta: { flex: 1 },
  title: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  sub: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, marginTop: 2 },
  ghostBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.cyan,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingBottom: 80 },
  centerText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.5, color: colors.textFaint },
});
