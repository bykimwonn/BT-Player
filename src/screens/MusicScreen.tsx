import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import { useLibrary, type LibraryTrack } from '../stores/libraryStore';
import { useSettings } from '../stores/settingsStore';
import { usePlayer, type QueueItem } from '../stores/playerStore';
import { scanLibrary } from '../services/mediaScanner';
import { playAudioQueue, ensureVisualizer } from '../hooks/useEngine';
import { btPlayer } from '../native/btPlayer';
import { colors, fonts, radius } from '../theme';
import { fmt } from '../components/WaveformScrubber';

type Props = {
  onOpenStage: () => void;
  onOpenDsp: () => void;
};

type Mode = 'ALL' | 'FAVORITES' | 'FOLDERS' | 'YTM';
const MODES: { label: string; id: Mode }[] = [
  { label: 'ALL', id: 'ALL' },
  { label: 'FAVORITES', id: 'FAVORITES' },
  { label: 'FOLDERS', id: 'FOLDERS' },
  { label: 'YTM PLAYLISTS', id: 'YTM' },
];

/** MUSIC workspace — search, filter chips, A–Z rail, Smart Gatekeeper scan. */
export function MusicScreen({ onOpenStage, onOpenDsp }: Props) {
  const { tracks, scanState, excludedCount, scanError } = useLibrary();
  const minDuration = useSettings((s) => s.minDurationSec);
  const excludeWhatsApp = useSettings((s) => s.excludeWhatsApp);
  const favorites = useSettings((s) => s.favorites);
  const toggleFavorite = useSettings((s) => s.toggleFavorite);
  const current = usePlayer((s) => s.current);
  const queue = usePlayer((s) => s.queue);

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<Mode>('ALL');
  const [folder, setFolder] = useState<string | null>(null);
  const [folderMap, setFolderMap] = useState<Record<string, string> | null>(null);
  const listRef = useRef<FlashListRef<LibraryTrack>>(null);

  // §3 YTM importer sheet state
  const [ytmOpen, setYtmOpen] = useState(false);
  const [ytmUrl, setYtmUrl] = useState('');
  const [ytmBusy, setYtmBusy] = useState(false);
  const [ytmError, setYtmError] = useState<string | null>(null);
  const [ytmResult, setYtmResult] = useState<{ queue: QueueItem[]; local: number; online: number; missing: number } | null>(null);

  // Lazy folder map — only fetched when the FOLDERS chip is first used.
  useEffect(() => {
    if (mode !== 'FOLDERS' || folderMap || tracks.length === 0) return;
    let alive = true;
    void btPlayer
      .getAssetFolders(tracks.map((t) => t.id))
      .then((map) => {
        if (alive) setFolderMap(map ?? {});
      })
      .catch(() => {
        if (alive) setFolderMap({});
      });
    return () => {
      alive = false;
    };
  }, [mode, folderMap, tracks]);

  const folders = useMemo(() => {
    if (!folderMap) return [];
    const set = new Set<string>();
    for (const t of tracks) {
      const f = folderMap[t.id];
      if (f) set.add(f);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [folderMap, tracks]);

  /** <10ms filter over title/artist/filename — memoized per keystroke. */
  const filtered = useMemo(() => {
    let base = tracks;
    if (mode === 'FAVORITES') base = base.filter((t) => favorites[t.id]);
    if (mode === 'FOLDERS' && folder) base = base.filter((t) => folderMap?.[t.id] === folder);
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.filename ?? '').toLowerCase().includes(q)
    );
  }, [tracks, mode, folder, folderMap, favorites, query]);

  const playAt = (index: number) => {
    if (!filtered.length) return;
    const q: QueueItem[] = filtered.map((t) => ({
      id: t.id,
      uri: t.uri,
      title: t.title,
      artist: t.artist,
      durationMs: t.durationMs,
    }));
    playAudioQueue(q, index, 0);
    void ensureVisualizer();
  };

  const jumpToLetter = (letter: string) => {
    const idx = filtered.findIndex((t) => {
      const c = (t.title ?? '').trim().charAt(0).toUpperCase();
      const l = /[A-Z]/.test(c) ? c : '#';
      return l === letter;
    });
    if (idx >= 0) {
      try {
        listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.06 });
      } catch {
        /* index not laid out yet — ignore */
      }
    }
  };

  const railLetters = useMemo(() => {
    const set = new Set<string>();
    for (const t of filtered) {
      const c = (t.title ?? '').trim().charAt(0).toUpperCase();
      set.add(/[A-Z]/.test(c) ? c : '#');
    }
    return [...set].sort((a, b) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)));
  }, [filtered]);

  const renderItem = ({ item, index }: { item: LibraryTrack; index: number }) => {
    const isCurrent = current?.id === item.id;
    const isFav = !!favorites[item.id];
    return (
      // Plain View: Reanimated entering animations inside FlashList leave
      // recycled cells stuck at opacity 0 — the blank-gap bug (§1).
      <View>
        <Pressable
          style={[styles.row, isCurrent && styles.rowActive]}
          onPress={() => playAt(index)}
        >
          <RowBadge track={item} active={isCurrent} index={index} />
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
          <Pressable hitSlop={8} onPress={() => toggleFavorite(item.id)} style={styles.heartBtn}>
            <Ionicons
              name={isFav ? 'heart' : 'heart-outline'}
              size={17}
              color={isFav ? colors.accent : colors.textFaint}
            />
          </Pressable>
        </Pressable>
      </View>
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
          <Text style={styles.scanBtnText}>{scanState === 'scanning' ? 'SCANNING…' : 'SCAN'}</Text>
        </Pressable>
      </View>

      {/* §3 search pill — filters title / artist / filename as you type */}
      <View style={styles.searchPill}>
        <Ionicons name="search" size={15} color={colors.textFaint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="SEARCH TITLE · ARTIST · FILE"
          placeholderTextColor={colors.textFaint}
          style={styles.searchInput}
          autoCorrect={false}
          returnKeyType="search"
        />
        {query.length > 0 ? (
          <Pressable hitSlop={10} onPress={() => setQuery('')}>
            <Ionicons name="close-circle" size={16} color={colors.textDim} />
          </Pressable>
        ) : null}
      </View>

      {/* §3 filter chips */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
        {MODES.map((m) => {
          const on = mode === m.id;
          return (
            <Pressable
              key={m.id}
              style={[styles.chip, on && styles.chipAccent]}
              onPress={() => {
                setMode(m.id);
                setFolder(null);
                if (m.id === 'YTM') setYtmOpen(true);
              }}
            >
              <Text style={[styles.chipText, on && styles.chipTextAccent]}>{m.label}</Text>
            </Pressable>
          );
        })}
        <View style={styles.chipDivider} />
        <View style={styles.chip}>
          <Text style={styles.chipText}>GATE ≥ {minDuration}s</Text>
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

      {/* §3 folder sub-chips */}
      {mode === 'FOLDERS' ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
          <Pressable style={[styles.chip, folder === null && styles.chipAccent]} onPress={() => setFolder(null)}>
            <Text style={[styles.chipText, folder === null && styles.chipTextAccent]}>ALL FOLDERS</Text>
          </Pressable>
          {folderMap === null ? (
            <View style={styles.chip}>
              <Text style={styles.chipText}>READING FOLDERS…</Text>
            </View>
          ) : (
            folders.map((f) => (
              <Pressable
                key={f}
                style={[styles.chip, folder === f && styles.chipAccent]}
                onPress={() => setFolder(f)}
              >
                <Text style={[styles.chipText, folder === f && styles.chipTextAccent]}>{f.toUpperCase()}</Text>
              </Pressable>
            ))
          )}
        </ScrollView>
      ) : null}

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
        <View style={styles.listArea}>
          <FlashList
            ref={listRef}
            data={filtered}
            keyExtractor={(t) => t.id}
            renderItem={renderItem}
            contentContainerStyle={styles.listContent}
          />
          {/* §3 right-edge A–Z rail */}
          {railLetters.length > 1 && query.length === 0 ? (
            <View style={styles.rail}>
              {railLetters.map((l) => (
                <Pressable key={l} hitSlop={4} onPress={() => jumpToLetter(l)} style={styles.railItem}>
                  <Text style={styles.railText}>{l}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      )}

      {ytmOpen ? (
        <YtmImportSheet
          url={ytmUrl}
          busy={ytmBusy}
          error={ytmError}
          result={ytmResult}
          onUrl={setYtmUrl}
          onClose={() => setYtmOpen(false)}
          onImport={() => void runYtmImport()}
          onPlay={() => {
            if (ytmResult && ytmResult.queue.length > 0) {
              playAudioQueue(ytmResult.queue, 0, 0);
              void ensureVisualizer();
              setYtmOpen(false);
            }
          }}
        />
      ) : null}
    </View>
  );

  /** §3 YTM importer: playlist URL → hybrid local+online queue. */
  async function runYtmImport() {
    setYtmBusy(true);
    setYtmError(null);
    setYtmResult(null);
    try {
      const listId = ytmUrl.match(/[?&]list=([\w-]{6,})/)?.[1];
      if (!listId) throw new Error('PASTE A music.youtube.com PLAYLIST LINK');

      const entries = await fetchPlaylistEntries(listId);
      if (entries.length === 0) throw new Error('PLAYLIST UNAVAILABLE (CONSENT WALL OR EMPTY)');

      const norm = (s: string) =>
        s
          .toLowerCase()
          .replace(/\([^)]*(mp3|kbps|\d{2,4}\s?k)[^)]*\)/gi, ' ')
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const localByTitle = new Map<string, LibraryTrack>();
      for (const t of tracks) {
        const key = norm(t.title);
        if (key && !localByTitle.has(key)) localByTitle.set(key, t);
      }

      const resolver = useSettings.getState().streamResolverUrl.trim().replace(/\/$/, '');
      const queue: QueueItem[] = [];
      let local = 0;
      let online = 0;
      let missing = 0;

      for (const e of entries.slice(0, 100)) {
        const key = norm(e.title);
        const match = key ? localByTitle.get(key) : undefined;
        if (match) {
          queue.push({ id: match.id, uri: match.uri, title: match.title, artist: match.artist, durationMs: match.durationMs });
          local++;
          continue;
        }
        if (resolver) {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 6000);
            const res = await fetch(`${resolver}/stream?videoId=${encodeURIComponent(e.videoId)}`, { signal: controller.signal });
            clearTimeout(timer);
            if (res.ok) {
              const data = (await res.json()) as { url?: string };
              if (data.url) {
                queue.push({ id: e.videoId, uri: data.url, title: e.title, artist: e.artist, durationMs: 0 });
                online++;
                continue;
              }
            }
          } catch {
            /* resolver offline — item counts as missing */
          }
        }
        missing++;
      }

      if (queue.length === 0) throw new Error('NO MATCHES — SET A STREAM RESOLVER IN SETTINGS');
      setYtmResult({ queue, local, online, missing });
    } catch (e) {
      setYtmError(e instanceof Error ? e.message : 'IMPORT FAILED');
    } finally {
      setYtmBusy(false);
    }
  }
}

/** Album art (lazy) for regular rows, animated 3-bar EQ icon while playing. */
function RowBadge({ track, active, index }: { track: LibraryTrack; active: boolean; index: number }) {
  const [art, setArt] = useState<string | null>(null);

  useEffect(() => {
    if (active || art || !track.uri) return;
    let alive = true;
    void btPlayer
      .getAlbumArt(track.uri)
      .then((u) => {
        if (alive && u) setArt(u);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, art, track.uri]);

  if (active) return <EqBars />;

  if (art) {
    return (
      <View style={styles.badge}>
        <Image source={{ uri: art }} style={styles.badgeImg} resizeMode="cover" />
      </View>
    );
  }

  return (
    <View style={styles.badge}>
      <Text style={styles.badgeIndexText}>{(index + 1).toString().padStart(2, '0')}</Text>
    </View>
  );
}

/** Animated 3-bar equalizer glyph — the active track's icon. */
function EqBars() {
  const b1 = useSharedValue(0.4);
  const b2 = useSharedValue(0.9);
  const b3 = useSharedValue(0.6);

  useEffect(() => {
    const loop = (v: typeof b1, peak: number, delayMs: number) => {
      v.value = withDelay(
        delayMs,
        withRepeat(withTiming(peak, { duration: 340, easing: Easing.inOut(Easing.quad) }), -1, true)
      );
    };
    loop(b1, 1, 0);
    loop(b2, 0.55, 120);
    loop(b3, 0.95, 240);
  }, [b1, b2, b3]);

  const s1 = useAnimatedStyle(() => ({ height: `${Math.round(b1.value * 100)}%` }));
  const s2 = useAnimatedStyle(() => ({ height: `${Math.round(b2.value * 100)}%` }));
  const s3 = useAnimatedStyle(() => ({ height: `${Math.round(b3.value * 100)}%` }));

  return (
    <View style={[styles.badge, styles.eqBadge]}>
      <Animated.View style={[styles.eqBar, s1]} />
      <Animated.View style={[styles.eqBar, s2]} />
      <Animated.View style={[styles.eqBar, s3]} />
    </View>
  );
}

/** §3 YTM import sheet — paste a playlist link, review the hybrid queue, play. */
function YtmImportSheet(props: {
  url: string;
  busy: boolean;
  error: string | null;
  result: { queue: QueueItem[]; local: number; online: number; missing: number } | null;
  onUrl: (v: string) => void;
  onClose: () => void;
  onImport: () => void;
  onPlay: () => void;
}) {
  return (
    <View style={styles.sheetBackdrop}>
      <View style={styles.sheet}>
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>YTM PLAYLIST IMPORT</Text>
          <Pressable hitSlop={10} onPress={props.onClose}>
            <Ionicons name="close" size={20} color={colors.textDim} />
          </Pressable>
        </View>
        <Text style={styles.sheetHint}>
          PASTE music.youtube.com/playlist?list=… — MATCHED SONGS PLAY FROM YOUR LIBRARY, THE REST STREAM ONLINE
        </Text>
        <View style={styles.sheetInputRow}>
          <TextInput
            value={props.url}
            onChangeText={props.onUrl}
            placeholder="https://music.youtube.com/playlist?list=…"
            placeholderTextColor={colors.textFaint}
            style={styles.sheetInput}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Pressable style={[styles.importBtn, props.busy && styles.importBtnBusy]} onPress={props.onImport} disabled={props.busy}>
            {props.busy ? <ActivityIndicator size="small" color={colors.bg} /> : <Text style={styles.importBtnText}>IMPORT</Text>}
          </Pressable>
        </View>
        {props.error ? <Text style={styles.sheetError}>{props.error}</Text> : null}
        {props.result ? (
          <View style={styles.sheetResult}>
            <Text style={styles.sheetResultText}>
              {props.result.queue.length} READY · {props.result.local} LOCAL · {props.result.online} ONLINE
              {props.result.missing > 0 ? ` · ${props.result.missing} UNAVAILABLE` : ''}
            </Text>
            <Pressable style={styles.playBtn} onPress={props.onPlay}>
              <Ionicons name="play" size={16} color={colors.bg} />
              <Text style={styles.playBtnText}>PLAY HYBRID QUEUE</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Fetch a YouTube/YTM playlist page and pull `[videoId, title, artist]`
 * entries out of the server-rendered `ytInitialData` blob. Falls back from
 * youtube.com to music.youtube.com (consent walls differ per host).
 */
async function fetchPlaylistEntries(
  listId: string
): Promise<{ videoId: string; title: string; artist: string }[]> {
  const hosts = ['https://www.youtube.com', 'https://music.youtube.com'];
  for (const host of hosts) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(`${host}/playlist?list=${encodeURIComponent(listId)}`, {
        signal: controller.signal,
        headers: { 'accept-language': 'en-US,en;q=0.9' },
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const html = await res.text();
      const out: { videoId: string; title: string; artist: string }[] = [];
      const chunks = html.split('"playlistVideoRenderer"');
      for (let i = 1; i < chunks.length && out.length < 200; i++) {
        const chunk = chunks[i].slice(0, 2500);
        const id = chunk.match(/"videoId":"([\w-]{6,})"/)?.[1];
        const title = chunk.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1];
        const artist =
          chunk.match(/"longBylineText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          chunk.match(/"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          'Unknown Artist';
        if (id && title) {
          out.push({
            videoId: id,
            title: title.replace(/\\u0026/g, '&').replace(/\\"/g, '"'),
            artist: artist.replace(/\\u0026/g, '&'),
          });
        }
      }
      if (out.length > 0) return out;
    } catch {
      /* try next host */
    }
  }
  return [];
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  toolbar: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 8 },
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

  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    height: 38,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  searchInput: {
    flex: 1,
    fontFamily: fonts.monoRegular,
    fontSize: 12,
    color: colors.text,
    padding: 0,
  },

  chipsScroll: { flexGrow: 0, marginBottom: 8 },
  chips: { paddingHorizontal: 16, gap: 6, alignItems: 'center' },
  chipDivider: { width: 1, height: 16, backgroundColor: colors.hairline, marginHorizontal: 3 },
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

  listArea: { flex: 1, flexDirection: 'row' },
  listContent: { paddingHorizontal: 16, paddingRight: 26, paddingBottom: 120 },

  rail: {
    position: 'absolute',
    right: 2,
    top: 4,
    bottom: 120,
    width: 20,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  railItem: { paddingHorizontal: 3, paddingVertical: 1 },
  railText: { fontFamily: fonts.mono, fontSize: 8.5, color: colors.textFaint },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 68,
    paddingHorizontal: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 8,
  },
  rowActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  badge: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  badgeImg: { width: 40, height: 40 },
  badgeIndexText: { fontFamily: fonts.mono, fontSize: 11, color: colors.textDim },
  eqBadge: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 3, backgroundColor: colors.accentSoft },
  eqBar: { width: 4, borderRadius: 2, backgroundColor: colors.accent },
  rowMeta: { flex: 1 },
  rowTitle: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  rowArtist: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, marginTop: 1 },
  rowTime: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textFaint },
  heartBtn: { padding: 2 },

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

  sheetBackdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(6, 7, 9, 0.82)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    zIndex: 60,
  },
  sheet: {
    width: '100%',
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    padding: 16,
    gap: 12,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 2, color: colors.accent },
  sheetHint: { fontFamily: fonts.monoRegular, fontSize: 9.5, lineHeight: 15, color: colors.textDim },
  sheetInputRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  sheetInput: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 10,
    fontFamily: fonts.monoRegular,
    fontSize: 11,
    color: colors.text,
  },
  importBtn: {
    height: 40,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: colors.cyan,
    alignItems: 'center',
    justifyContent: 'center',
  },
  importBtnBusy: { opacity: 0.7 },
  importBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.4, color: colors.bg },
  sheetError: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 0.8, color: colors.danger },
  sheetResult: { gap: 10 },
  sheetResultText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1, color: colors.cyan },
  playBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 42,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
  },
  playBtnText: { fontFamily: fonts.mono, fontSize: 11.5, letterSpacing: 1.6, color: colors.bg },
});
