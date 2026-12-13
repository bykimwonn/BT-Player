import React, { useMemo } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useLibrary, type LibraryTrack } from '../stores/libraryStore';
import { useSettings } from '../stores/settingsStore';
import { usePlayer, type QueueItem } from '../stores/playerStore';
import { scanLibrary } from '../services/mediaScanner';
import { playAudioQueue, ensureVisualizer } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';
import { fmt } from '../components/WaveformScrubber';

type Props = {
  onOpenStage: () => void;
  onOpenDsp: () => void;
};

/** MUSIC workspace — Smart Gatekeeper scan + sorted library + queue controls. */
export function MusicScreen({ onOpenStage, onOpenDsp }: Props) {
  const { tracks, scanState, excludedCount, scanError } = useLibrary();
  const minDuration = useSettings((s) => s.minDurationSec);
  const excludeWhatsApp = useSettings((s) => s.excludeWhatsApp);
  const current = usePlayer((s) => s.current);
  const queue = usePlayer((s) => s.queue);

  const items = useMemo<QueueItem[]>(
    () => tracks.map((t) => ({ id: t.id, uri: t.uri, title: t.title, artist: t.artist, durationMs: t.durationMs })),
    [tracks]
  );

  const playAt = (index: number) => {
    if (!items.length) return;
    playAudioQueue(items, index, 0);
    void ensureVisualizer();
  };

  const renderItem = ({ item, index }: { item: LibraryTrack; index: number }) => {
    const isCurrent = current?.id === item.id;
    return (
      <Animated.View entering={FadeInDown.delay(Math.min(index, 12) * 18).duration(260)}>
        <Pressable
          style={[styles.row, isCurrent && styles.rowActive]}
          onPress={() => playAt(index)}
          onLongPress={() => playAt(index)}
        >
          <View style={[styles.rowIndex, isCurrent && styles.rowIndexActive]}>
            <Text style={[styles.rowIndexText, isCurrent && { color: colors.bg }]}>
              {isCurrent ? '▶' : (index + 1).toString().padStart(2, '0')}
            </Text>
          </View>
          <View style={styles.rowMeta}>
            <Text numberOfLines={1} style={[styles.rowTitle, isCurrent && { color: colors.accent }]}>
              {item.title}
            </Text>
            <Text numberOfLines={1} style={styles.rowArtist}>
              {item.artist}
            </Text>
          </View>
          <Text style={styles.rowTime}>{fmt(item.durationMs)}</Text>
          <Ionicons
            name={queue.some((q) => q.id === item.id) ? 'list' : 'musical-note-outline'}
            size={13}
            color={colors.textFaint}
          />
        </Pressable>
      </Animated.View>
    );
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.toolbar}>
        <Pressable style={styles.stageBtn} onPress={onOpenStage}>
          <Ionicons name="disc-outline" size={15} color={colors.bg} />
          <Text style={styles.stageBtnText}>STAGE</Text>
        </Pressable>
        <Pressable style={styles.dspBtn} onPress={onOpenDsp}>
          <Ionicons name="options-outline" size={15} color={colors.cyan} />
          <Text style={styles.dspBtnText}>PRO DSP</Text>
        </Pressable>
        <Pressable style={styles.scanBtn} onPress={() => void scanLibrary()}>
          <Ionicons name="scan-outline" size={15} color={colors.text} />
          <Text style={styles.scanBtnText}>
            {scanState === 'scanning' ? 'SCANNING…' : 'SCAN'}
          </Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
        <View style={[styles.chip, styles.chipAccent]}>
          <Text style={styles.chipTextAccent}>GATE ≥ {minDuration}s</Text>
        </View>
        {excludeWhatsApp ? (
          <View style={styles.chip}>
            <Text style={styles.chipText}>WA EXCLUDED</Text>
          </View>
        ) : null}
        <View style={styles.chip}>
          <Text style={styles.chipText}>{tracks.length} TRACKS</Text>
        </View>
        {excludedCount > 0 ? (
          <View style={styles.chip}>
            <Text style={styles.chipText}>{excludedCount} FILTERED</Text>
          </View>
        ) : null}
        {scanState === 'error' ? (
          <View style={[styles.chip, styles.chipError]}>
            <Text style={styles.chipTextError}>{(scanError ?? 'ERROR').toUpperCase()}</Text>
          </View>
        ) : null}
      </ScrollView>

      {scanState === 'scanning' && tracks.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.centerText}>READING MEDIASTORE…</Text>
        </View>
      ) : tracks.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="musical-notes-outline" size={40} color={colors.textFaint} />
          <Text style={styles.centerText}>NO TRACKS PASSED THE GATEKEEPER</Text>
          <Pressable style={styles.emptyScan} onPress={() => void scanLibrary()}>
            <Text style={styles.emptyScanText}>RUN SMART SCAN</Text>
          </Pressable>
        </View>
      ) : (
        <FlashList
          data={tracks}
          keyExtractor={(t) => t.id}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  toolbar: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 10 },
  stageBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.md,
  },
  stageBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.5, color: colors.bg },
  dspBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.cyanSoft,
    borderWidth: 1,
    borderColor: colors.cyan,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.md,
  },
  dspBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.5, color: colors.cyan },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.md,
    marginLeft: 'auto',
  },
  scanBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.2, color: colors.text },
  chipsScroll: { flexGrow: 0, marginBottom: 8 },
  chips: { paddingHorizontal: 16, gap: 6 },
  chip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  chipAccent: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipError: { borderColor: colors.danger },
  chipText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.textDim },
  chipTextAccent: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.accent },
  chipTextError: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.danger },
  listContent: { paddingHorizontal: 16, paddingBottom: 120 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 6,
  },
  rowActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  rowIndex: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowIndexActive: { backgroundColor: colors.accent },
  rowIndexText: { fontFamily: fonts.mono, fontSize: 10, color: colors.textDim },
  rowMeta: { flex: 1 },
  rowTitle: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  rowArtist: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, marginTop: 1 },
  rowTime: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textFaint },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingBottom: 80 },
  centerText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.5, color: colors.textFaint },
  emptyScan: {
    marginTop: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  emptyScanText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.5, color: colors.accent },
});
