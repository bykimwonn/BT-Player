import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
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
import { useYtm, type YtmPlaylist } from '../stores/ytmStore';
import { fetchPlaylist, buildHybridQueue, parsePlaylistId, type YtmEntry } from '../services/ytm';
import { PlaylistArranger } from '../components/PlaylistArranger';
import { getPlaylists, upsertPlaylist, type Playlist } from '../stores/playlistStore';
import { useIdentify, IdentifyRadar } from '../components/IdentifyFab';

type Mode = 'ALL' | 'FAVORITES' | 'FOLDERS' | 'YTM' | 'PLAYLISTS';
const MODES: { label: string; id: Mode }[] = [
  { label: 'ALL', id: 'ALL' },
  { label: 'FAVORITES', id: 'FAVORITES' },
  { label: 'FOLDERS', id: 'FOLDERS' },
  { label: 'YTM PLAYLISTS', id: 'YTM' },
  { label: '\u2261 PLAYLISTS', id: 'PLAYLISTS' },
];

/** MUSIC workspace — search, filter chips, A–Z rail, Smart Gatekeeper scan. */
export function MusicScreen() {
  const { tracks, scanState, scanError } = useLibrary();
  const favorites = useSettings((s) => s.favorites);
  const toggleFavorite = useSettings((s) => s.toggleFavorite);
  const current = usePlayer((s) => s.current);
  const queue = usePlayer((s) => s.queue);
  const playerIndex = usePlayer((s) => s.index);
  const positionMs = usePlayer((s) => s.positionMs);
  const repeatMode = usePlayer((s) => s.repeatMode);

  const [query, setQuery] = useState('');
  const identify = useIdentify();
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
  const [ytmPending, setYtmPending] = useState<{ id: string; url: string; title: string; coverUrl: string; entries: YtmEntry[] } | null>(null);
  const playlists = useYtm((s) => s.playlists);
  const savePlaylist = useYtm((s) => s.savePlaylist);
  const updateEntries = useYtm((s) => s.updateEntries);
  const removePlaylist = useYtm((s) => s.removePlaylist);
  const removeTrack = useLibrary((s) => s.removeTrack);
  const updateTrackMeta = useLibrary((s) => s.updateTrackMeta);

  // ── sort + long-press track actions ──
  type SortKey = 'MODIFIED_NEWEST' | 'MODIFIED_OLDEST' | 'MOST_PLAYED' | 'FAVS_FIRST' | 'TITLE_AZ' | 'TITLE_ZA' | 'ARTIST_AZ' | 'ARTIST_ZA';
  const SORTS: { id: SortKey; label: string }[] = [
    { id: 'MODIFIED_NEWEST', label: 'DATE MODIFIED · NEWEST' },
    { id: 'MODIFIED_OLDEST', label: 'DATE MODIFIED · OLDEST' },
    { id: 'TITLE_AZ', label: 'SONG NAME · A–Z' },
    { id: 'TITLE_ZA', label: 'SONG NAME · Z–A' },
    { id: 'ARTIST_AZ', label: 'ARTIST · A–Z' },
    { id: 'ARTIST_ZA', label: 'ARTIST · Z–A' },
    { id: 'MOST_PLAYED', label: 'MOST PLAYED' },
    { id: 'FAVS_FIRST', label: 'FAVOURITES FIRST' },
  ];
  const [sortKey, setSortKey] = useState<SortKey>('MODIFIED_NEWEST');
  const [sortOpen, setSortOpen] = useState(false);
  const [playStats, setPlayStats] = useState<Record<string, { plays: number }>>({});
  const [actionTrack, setActionTrack] = useState<LibraryTrack | null>(null);
  const [editTrack, setEditTrack] = useState<LibraryTrack | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [statsOpen, setStatsOpen] = useState(false);
  const [pickTrack, setPickTrack] = useState<LibraryTrack | null>(null);
  const [bulkPlaylistIds, setBulkPlaylistIds] = useState<string[] | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [plLists, setPlLists] = useState<Playlist[]>([]);
  const [newPlName, setNewPlName] = useState('');

  useEffect(() => {
    void btPlayer
      .telemetryJson()
      .then((j) => {
        if (j) setPlayStats(JSON.parse(j) as Record<string, { plays: number }>);
      })
      .catch(() => {});
  }, []);

  const openPlaylistPicker = (t: LibraryTrack) => {
    setBulkPlaylistIds(null);
    setPickTrack(t);
    setPlLists(getPlaylists());
    setNewPlName('');
  };

  const createPlaylistWith = () => {
    const name = newPlName.trim();
    const addingMany = !!bulkPlaylistIds;
    const ids = bulkPlaylistIds ?? (pickTrack ? [pickTrack.id] : []);
    if (!name || ids.length === 0) return;
    upsertPlaylist({
      id: `pl-${Date.now().toString(36)}`,
      name: name.toUpperCase(),
      trackIds: ids,
      updatedAt: Date.now(),
    });
    setNewPlName('');
    setPickTrack(null);
    if (addingMany) {
      setSelectionMode(false);
      setSelectedIds(new Set());
    }
    setBulkPlaylistIds(null);
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelection = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setBulkPlaylistIds(null);
  };

  const openBulkPlaylist = () => {
    const ids = filtered.filter((t) => selectedIds.has(t.id)).map((t) => t.id);
    const first = tracks.find((t) => t.id === ids[0]);
    if (!first || ids.length === 0) return;
    setPickTrack(first);
    setBulkPlaylistIds(ids);
    setPlLists(getPlaylists());
    setNewPlName('');
  };

  const queueSelected = () => {
    const additions = filtered
      .filter((t) => selectedIds.has(t.id) && !queue.some((q) => q.id === t.id))
      .map((t) => ({ id: t.id, uri: t.uri, title: t.title, artist: t.artist, durationMs: t.durationMs }));
    const next = [...queue, ...additions];
    void btPlayer.setQueue(next, Math.max(0, playerIndex), positionMs);
    usePlayer.getState().setQueue(next);
    clearSelection();
  };

  const deleteSelected = () => {
    const selected = filtered.filter((t) => selectedIds.has(t.id));
    if (selected.length === 0) return;
    Alert.alert('DELETE TRACKS', `Delete ${selected.length} selected file(s) from this device?`, [
      { text: 'CANCEL', style: 'cancel' },
      {
        text: 'DELETE',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            const results = await Promise.all(
              selected.map(async (track) => ({ track, ok: await btPlayer.deleteMedia(track.uri).catch(() => false) }))
            );
            results.filter((r) => r.ok).forEach((r) => removeTrack(r.track.id));
            const failed = results.filter((r) => !r.ok).length;
            if (failed > 0) Alert.alert('DELETE', `${failed} file(s) could not be deleted.`);
            clearSelection();
          })();
        },
      },
    ]);
  };

  const doDelete = async (t: LibraryTrack) => {
    setActionTrack(null);
    const ok = await btPlayer.deleteMedia(t.uri).catch(() => false);
    if (ok) removeTrack(t.id);
    else Alert.alert('DELETE', 'Could not delete this track (permission or file missing).');
  };

  const doSetRingtone = async (t: LibraryTrack) => {
    setActionTrack(null);
    const res = await btPlayer.setRingtone(t.uri).catch(() => 'FAILED: request error');
    Alert.alert('RINGTONE', res === 'OK' ? `"${t.title}" is now your ringtone.` : res);
  };

  const openEditMeta = (t: LibraryTrack) => {
    setEditTrack(t);
    setEditTitle(t.title);
    setEditArtist(t.artist);
    setActionTrack(null);
  };

  const doSaveMeta = async () => {
    if (!editTrack) return;
    const title = editTitle.trim() || editTrack.title;
    const artist = editArtist.trim() || editTrack.artist;
    const ok = await btPlayer.editTrackMediaMeta(editTrack.id, title, artist).catch(() => false);
    if (ok) updateTrackMeta(editTrack.id, title, artist);
    setEditTrack(null);
  };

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
  // React Compiler cannot prove `out.sort` is a copy-safe mutation here; `out`
  // is a fresh array and sorting does not mutate the library store.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const filtered = useMemo(() => {
    let base = tracks;
    if (mode === 'FAVORITES') base = base.filter((t) => favorites[t.id]);
    if (mode === 'FOLDERS' && folder) base = base.filter((t) => folderMap?.[t.id] === folder);
    const q = query.trim().toLowerCase();
    const out = q
      ? base.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            (t.filename ?? '').toLowerCase().includes(q)
        )
      : base.slice();
    switch (sortKey) {
      case 'MODIFIED_NEWEST':
        out.sort((a, b) => (b.modifiedAt ?? b.createdAt) - (a.modifiedAt ?? a.createdAt));
        break;
      case 'MODIFIED_OLDEST':
        out.sort((a, b) => (a.modifiedAt ?? a.createdAt) - (b.modifiedAt ?? b.createdAt));
        break;
      case 'MOST_PLAYED':
        out.sort(
          (a, b) =>
            (playStats[b.id]?.plays ?? 0) - (playStats[a.id]?.plays ?? 0) ||
            a.title.localeCompare(b.title)
        );
        break;
      case 'FAVS_FIRST':
        out.sort(
          (a, b) => (favorites[b.id] ? 1 : 0) - (favorites[a.id] ? 1 : 0) || a.title.localeCompare(b.title)
        );
        break;
      case 'TITLE_AZ':
        out.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case 'TITLE_ZA':
        out.sort((a, b) => b.title.localeCompare(a.title));
        break;
      case 'ARTIST_AZ':
        out.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
        break;
      case 'ARTIST_ZA':
        out.sort((a, b) => b.artist.localeCompare(a.artist) || b.title.localeCompare(a.title));
        break;
    }
    return out;
  }, [tracks, mode, folder, folderMap, favorites, query, sortKey, playStats]);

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

  // `filtered` is memoized above and treated read-only in this derivation.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const railLetters = useMemo(() => {
    const set = new Set<string>();
    for (const t of filtered) {
      const c = (t.title ?? '').trim().charAt(0).toUpperCase();
      set.add(/[A-Z]/.test(c) ? c : '#');
    }
    return [...set].sort((a, b) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)));
  }, [filtered]); // eslint-disable-line react-hooks/preserve-manual-memoization

  const renderItem = ({ item, index }: { item: LibraryTrack; index: number }) => {
    const isCurrent = current?.id === item.id;
    const isFav = !!favorites[item.id];
    return (
      // Plain View: Reanimated entering animations inside FlashList leave
      // recycled cells stuck at opacity 0 — the blank-gap bug (§1).
      <View>
        <Pressable
          style={[
            styles.row,
            isCurrent && styles.rowActive,
            selectedIds.has(item.id) && styles.rowSelected,
          ]}
          onPress={() => (selectionMode ? toggleSelected(item.id) : playAt(index))}
          onLongPress={() => {
            if (!selectionMode) {
              setSelectionMode(true);
              setSelectedIds(new Set([item.id]));
            } else toggleSelected(item.id);
          }}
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
          {selectionMode ? (
            <Ionicons
              name={selectedIds.has(item.id) ? 'checkmark-circle' : 'ellipse-outline'}
              size={18}
              color={selectedIds.has(item.id) ? colors.accent : colors.textFaint}
            />
          ) : (
            <Ionicons
              name={queue.some((q) => q.id === item.id) ? 'list' : 'musical-note-outline'}
              size={13}
              color={colors.textFaint}
            />
          )}
          {!selectionMode ? (
            <Pressable hitSlop={8} onPress={() => setActionTrack(item)} style={styles.heartBtn}>
              <Ionicons name="ellipsis-horizontal" size={16} color={colors.textFaint} />
            </Pressable>
          ) : null}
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
        <IdentifyRadar ctl={identify} />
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
        {scanState === 'error' ? (
          <View style={[styles.chip, styles.chipError]}>
            <Text style={styles.chipTextError}>{(scanError ?? 'ERROR').toUpperCase()}</Text>
          </View>
        ) : null}
        <Pressable style={styles.chip} onPress={() => void scanLibrary()}>
          <Text style={styles.chipText}>{scanState === 'scanning' ? 'SCANNING…' : '↻ SCAN'}</Text>
        </Pressable>
        <Pressable style={[styles.chip, styles.sortChip]} onPress={() => setSortOpen(true)}>
          <Ionicons name="swap-vertical-outline" size={12} color={colors.accent} />
          <Text style={[styles.chipText, { color: colors.accent }]}>
            {SORTS.find((s) => s.id === sortKey)?.label}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.chip, repeatMode === 1 && styles.chipAccent]}
          onPress={() => void btPlayer.setRepeatMode(repeatMode === 1 ? 0 : 1)}
          accessibilityRole="switch"
          accessibilityState={{ checked: repeatMode === 1 }}
        >
          <Ionicons name="repeat" size={12} color={repeatMode === 1 ? colors.accent : colors.textDim} />
          <Text style={[styles.chipText, repeatMode === 1 && styles.chipTextAccent]}>
            {repeatMode === 1 ? 'REPEAT PLAYLIST ON' : repeatMode === 2 ? 'REPEAT ONE' : 'REPEAT PLAYLIST OFF'}
          </Text>
        </Pressable>
        <Pressable style={styles.chip} onPress={() => setStatsOpen(true)}>
          <Text style={styles.chipText}>STATS</Text>
        </Pressable>
        {mode !== 'PLAYLISTS' ? (
          <Pressable
            style={[styles.chip, selectionMode && styles.chipAccent]}
            onPress={() => (selectionMode ? clearSelection() : setSelectionMode(true))}
          >
            <Text style={[styles.chipText, selectionMode && styles.chipTextAccent]}>
              {selectionMode ? 'CANCEL SELECT' : 'SELECT'}
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>

      {selectionMode ? (
        <View style={styles.bulkBar}>
          <Text style={styles.bulkCount}>{selectedIds.size} SELECTED</Text>
          <Pressable
            style={styles.bulkAction}
            onPress={() => setSelectedIds(new Set(filtered.map((t) => t.id)))}
          >
            <Text style={styles.bulkActionText}>ALL</Text>
          </Pressable>
          <Pressable style={styles.bulkAction} onPress={queueSelected} disabled={selectedIds.size === 0}>
            <Text style={styles.bulkActionText}>QUEUE</Text>
          </Pressable>
          <Pressable
            style={styles.bulkAction}
            onPress={() => {
              filtered.filter((t) => selectedIds.has(t.id)).forEach((t) => toggleFavorite(t.id));
              clearSelection();
            }}
            disabled={selectedIds.size === 0}
          >
            <Text style={styles.bulkActionText}>FAV</Text>
          </Pressable>
          <Pressable style={styles.bulkAction} onPress={openBulkPlaylist} disabled={selectedIds.size === 0}>
            <Text style={styles.bulkActionText}>PLAYLIST</Text>
          </Pressable>
          <Pressable style={[styles.bulkAction, styles.bulkDelete]} onPress={deleteSelected} disabled={selectedIds.size === 0}>
            <Text style={[styles.bulkActionText, { color: colors.danger }]}>DELETE</Text>
          </Pressable>
        </View>
      ) : null}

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

      {mode !== 'PLAYLISTS' && tracks.length > 0 ? (
        <Text style={styles.listStatus}>
          {filtered.length} TRACKS · {SORTS.find((s) => s.id === sortKey)?.label}
        </Text>
      ) : null}

      {mode === 'PLAYLISTS' ? (
        <PlaylistArranger />
      ) : scanState === 'scanning' && tracks.length === 0 ? (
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
            extraData={{ selectionMode, selectedIds }}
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
          pending={ytmPending}
          playlists={playlists}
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
          onSave={() => {
            if (ytmPending) {
              savePlaylist({
                id: ytmPending.id,
                title: ytmPending.title,
                url: ytmPending.url,
                coverUrl: ytmPending.coverUrl || undefined,
                entries: ytmPending.entries,
                syncedAt: Date.now(),
              });
            }
          }}
          onPlaySaved={(pl) => void playSaved(pl)}
          onSync={(pl) => void syncSaved(pl)}
          onRemove={removePlaylist}
        />
      ) : null}

      {/* long-press actions — add to playlist · favourite · delete */}
      {actionTrack ? (
        <Modal visible animationType="fade" transparent onRequestClose={() => setActionTrack(null)}>
          <Pressable style={styles.actBackdrop} onPress={() => setActionTrack(null)}>
            <Pressable style={styles.actCard} onPress={() => {}}>
              <Text style={styles.actTitle} numberOfLines={1}>
                {actionTrack.title}
              </Text>
              <Text style={styles.actSub} numberOfLines={1}>
                {actionTrack.artist} · {fmt(actionTrack.durationMs)}
              </Text>
              <Pressable
                style={styles.actRow}
                onPress={() => openPlaylistPicker(actionTrack)}
              >
                <Ionicons name="add-circle-outline" size={20} color={colors.accent} />
                <Text style={styles.actRowText}>ADD TO PLAYLIST</Text>
              </Pressable>
              <Pressable style={styles.actRow} onPress={() => openEditMeta(actionTrack)}>
                <Ionicons name="create-outline" size={20} color={colors.accent} />
                <Text style={styles.actRowText}>EDIT TITLE / ARTIST</Text>
              </Pressable>
              <Pressable style={styles.actRow} onPress={() => void doSetRingtone(actionTrack)}>
                <Ionicons name="notifications-outline" size={20} color={colors.cyan} />
                <Text style={styles.actRowText}>SET AS RINGTONE</Text>
              </Pressable>
              <Pressable
                style={styles.actRow}
                onPress={() => {
                  toggleFavorite(actionTrack.id);
                  setActionTrack(null);
                }}
              >
                <Ionicons
                  name={favorites[actionTrack.id] ? 'heart' : 'heart-outline'}
                  size={20}
                  color={colors.accent}
                />
                <Text style={styles.actRowText}>
                  {favorites[actionTrack.id] ? 'REMOVE FAVORITE' : 'ADD FAVORITE'}
                </Text>
              </Pressable>
              <Pressable style={styles.actRow} onPress={() => void doDelete(actionTrack)}>
                <Ionicons name="trash-outline" size={20} color={colors.danger} />
                <Text style={[styles.actRowText, { color: colors.danger }]}>DELETE FROM DEVICE</Text>
              </Pressable>
              <Pressable style={styles.actRow} onPress={() => setActionTrack(null)}>
                <Ionicons name="close-circle-outline" size={20} color={colors.textDim} />
                <Text style={styles.actRowText}>CANCEL</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}

      {/* playlist chooser — pick an existing playlist or create one */}
      {pickTrack ? (
        <Modal visible animationType="slide" transparent onRequestClose={() => setPickTrack(null)}>
          <View style={styles.actBackdrop}>
            <View style={[styles.actCard, { maxHeight: '76%' }]}>
              <View style={styles.actHeadRow}>
                <Text style={styles.actTitle} numberOfLines={1}>
                  ADD {bulkPlaylistIds?.length ?? 1} TRACKS TO PLAYLIST
                </Text>
                <Pressable hitSlop={8} onPress={() => setPickTrack(null)}>
                  <Ionicons name="close" size={22} color={colors.textDim} />
                </Pressable>
              </View>
              <Text style={styles.actSub} numberOfLines={1}>
                {bulkPlaylistIds ? `${bulkPlaylistIds.length} selected tracks` : pickTrack.title}
              </Text>
              <View style={styles.createRow}>
                <TextInput
                  value={newPlName}
                  onChangeText={setNewPlName}
                  placeholder="NEW PLAYLIST NAME…"
                  placeholderTextColor={colors.textFaint}
                  style={styles.createInput}
                />
                <Pressable style={styles.createBtn} onPress={createPlaylistWith}>
                  <Text style={styles.createBtnText}>CREATE</Text>
                </Pressable>
              </View>
              <ScrollView style={{ maxHeight: 340 }}>
                {plLists.length === 0 ? (
                  <Text style={styles.actEmpty}>NO PLAYLISTS YET — CREATE ONE ABOVE</Text>
                ) : (
                  plLists.map((pl) => (
                    <Pressable
                      key={pl.id}
                      style={styles.actRow}
                      onPress={() => {
                        if (!pickTrack) return;
                        const idsToAdd = bulkPlaylistIds ?? [pickTrack.id];
                        const merged = [...pl.trackIds, ...idsToAdd.filter((id) => !pl.trackIds.includes(id))];
                        upsertPlaylist({ ...pl, trackIds: merged, updatedAt: Date.now() });
                        setPickTrack(null);
                        setBulkPlaylistIds(null);
                        clearSelection();
                      }}
                    >
                      <Ionicons name="list-outline" size={20} color={colors.cyan} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.actRowText}>{pl.name.toUpperCase()}</Text>
                        <Text style={styles.actSub}>{pl.trackIds.length} TRACKS</Text>
                      </View>
                      {pickTrack && (bulkPlaylistIds ?? [pickTrack.id]).every((id) => pl.trackIds.includes(id)) ? (
                        <Ionicons name="checkmark-circle" size={18} color={colors.success} />
                      ) : null}
                    </Pressable>
                  ))
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      ) : null}

      {/* sort menu */}
      {sortOpen ? (
        <Modal visible animationType="fade" transparent onRequestClose={() => setSortOpen(false)}>
          <Pressable style={styles.actBackdrop} onPress={() => setSortOpen(false)}>
            <Pressable style={styles.actCard} onPress={() => {}}>
              <Text style={styles.actTitle}>SORT MUSIC BY</Text>
              {SORTS.map((s) => (
                <Pressable
                  key={s.id}
                  style={styles.actRow}
                  onPress={() => {
                    setSortKey(s.id);
                    setSortOpen(false);
                  }}
                >
                  <Ionicons
                    name={sortKey === s.id ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={sortKey === s.id ? colors.accent : colors.textFaint}
                  />
                  <Text style={[styles.actRowText, sortKey === s.id && { color: colors.accent }]}>
                    {s.label}
                  </Text>
                </Pressable>
              ))}
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}

      {/* edit title / artist — writes through MediaStore */}
      {editTrack ? (
        <Modal visible animationType="fade" transparent onRequestClose={() => setEditTrack(null)}>
          <Pressable style={styles.actBackdrop} onPress={() => setEditTrack(null)}>
            <Pressable style={styles.actCard} onPress={() => {}}>
              <Text style={styles.actTitle}>EDIT TRACK</Text>
              <Text style={styles.actSub} numberOfLines={1}>
                {editTrack.filename}
              </Text>
              <TextInput
                value={editTitle}
                onChangeText={setEditTitle}
                placeholder="TITLE"
                placeholderTextColor={colors.textFaint}
                style={styles.createInput}
              />
              <View style={{ height: 8 }} />
              <TextInput
                value={editArtist}
                onChangeText={setEditArtist}
                placeholder="ARTIST"
                placeholderTextColor={colors.textFaint}
                style={styles.createInput}
              />
              <Pressable style={styles.editSaveBtn} onPress={() => void doSaveMeta()}>
                <Text style={styles.createBtnText}>SAVE</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}

      {/* playback stats — top tracks by play count */}
      {statsOpen ? (
        <Modal visible animationType="fade" transparent onRequestClose={() => setStatsOpen(false)}>
          <Pressable style={styles.actBackdrop} onPress={() => setStatsOpen(false)}>
            <Pressable style={styles.actCard} onPress={() => {}}>
              <Text style={styles.actTitle}>PLAYBACK STATS</Text>
              {(() => {
                const entries = Object.entries(playStats).sort(
                  (a, b) => b[1].plays - a[1].plays
                );
                const total = entries.reduce((sum, [, v]) => sum + v.plays, 0);
                return (
                  <>
                    <Text style={styles.actSub}>
                      {total} PLAYS · {entries.length} TRACKS PLAYED
                    </Text>
                    {entries.length === 0 ? (
                      <Text style={styles.actEmpty}>NO PLAYS RECORDED YET — PLAY SOMETHING</Text>
                    ) : (
                      entries.slice(0, 8).map(([id, v], i) => {
                        const t = tracks.find((x) => x.id === id);
                        return (
                          <View key={id} style={styles.statRow}>
                            <Text style={styles.statRank}>{i + 1}</Text>
                            <Text style={styles.statTitle} numberOfLines={1}>
                              {(t?.title ?? id).toUpperCase()}
                            </Text>
                            <Text style={styles.statPlays}>{v.plays}×</Text>
                          </View>
                        );
                      })
                    )}
                  </>
                );
              })()}
              <Pressable style={styles.editSaveBtn} onPress={() => setStatsOpen(false)}>
                <Text style={styles.createBtnText}>CLOSE</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}
    </View>
  );

  /** Module 2 — playlist URL → persisted metadata + hybrid local+online queue. */
  async function runYtmImport() {
    setYtmBusy(true);
    setYtmError(null);
    setYtmResult(null);
    try {
      const listId = parsePlaylistId(ytmUrl);
      if (!listId) throw new Error('PASTE A music.youtube.com PLAYLIST LINK');
      const pl = await fetchPlaylist(listId);
      if (pl.entries.length === 0) {
        throw new Error(
          /^RD/i.test(listId)
            ? 'YOUTUBE MIX LINK RETURNED NO TRACKS — TRY A SAVED PLAYLIST LINK'
            : 'NO TRACKS RETURNED — CHECK YOUTUBE SIGN-IN AND PLAYLIST ACCESS'
        );
      }
      setYtmPending({ id: listId, url: ytmUrl, title: pl.title, coverUrl: pl.coverUrl, entries: pl.entries });
      const res = await buildHybridQueue(pl.entries, tracks, useSettings.getState().streamResolverUrl);
      setYtmResult(res);
    } catch (e) {
      setYtmError(e instanceof Error ? e.message : 'IMPORT FAILED');
    } finally {
      setYtmBusy(false);
    }
  }

  /** PLAY a saved playlist — rebuilds its hybrid queue on demand. */
  async function playSaved(pl: YtmPlaylist) {
    setYtmBusy(true);
    setYtmError(null);
    try {
      const res = await buildHybridQueue(pl.entries, tracks, useSettings.getState().streamResolverUrl);
      if (res.queue.length === 0) throw new Error('NOTHING PLAYABLE — SET A STREAM RESOLVER');
      playAudioQueue(res.queue, 0, 0);
      void ensureVisualizer();
      setYtmOpen(false);
    } catch (e) {
      setYtmError(e instanceof Error ? e.message : 'PLAY FAILED');
    } finally {
      setYtmBusy(false);
    }
  }

  /** SYNC NOW — refetch the playlist from YouTube and refresh the preview. */
  async function syncSaved(pl: YtmPlaylist) {
    setYtmBusy(true);
    setYtmError(null);
    setYtmResult(null);
    try {
      const fresh = await fetchPlaylist(pl.id);
      if (fresh.entries.length === 0) throw new Error('SYNC FAILED (CONSENT WALL OR EMPTY)');
      updateEntries(pl.id, fresh.entries, fresh.coverUrl);
      setYtmPending({ id: pl.id, url: pl.url, title: fresh.title || pl.title, coverUrl: fresh.coverUrl, entries: fresh.entries });
      const res = await buildHybridQueue(fresh.entries, tracks, useSettings.getState().streamResolverUrl);
      setYtmResult(res);
    } catch (e) {
      setYtmError(e instanceof Error ? e.message : 'SYNC FAILED');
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

/** Module 2 — import sheet: paste, preview the hybrid queue, save & sync. */
function YtmImportSheet(props: {
  url: string;
  busy: boolean;
  error: string | null;
  result: { queue: QueueItem[]; local: number; online: number; missing: number } | null;
  pending: { id: string; url: string; title: string; coverUrl: string; entries: YtmEntry[] } | null;
  playlists: YtmPlaylist[];
  onUrl: (v: string) => void;
  onClose: () => void;
  onImport: () => void;
  onPlay: () => void;
  onSave: () => void;
  onPlaySaved: (pl: YtmPlaylist) => void;
  onSync: (pl: YtmPlaylist) => void;
  onRemove: (id: string) => void;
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
          PASTE music.youtube.com/playlist?list=… — MATCHED SONGS PLAY FROM YOUR LIBRARY, THE REST STREAM ONLINE AND CACHE FOR OFFLINE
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
            <View style={styles.resultBtns}>
              <Pressable style={styles.playBtn} onPress={props.onPlay}>
                <Ionicons name="play" size={16} color={colors.bg} />
                <Text style={styles.playBtnText}>PLAY</Text>
              </Pressable>
              {props.pending ? (
                <Pressable style={styles.saveBtn} onPress={props.onSave}>
                  <Ionicons name="bookmark" size={15} color={colors.bg} />
                  <Text style={styles.saveBtnText}>SAVE ({props.pending.entries.length})</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {props.playlists.length > 0 ? (
          <View style={styles.savedBox}>
            <Text style={styles.savedHead}>SAVED PLAYLISTS</Text>
            {props.playlists.map((pl) => (
              <View key={pl.id} style={styles.savedRow}>
                {pl.coverUrl ? (
                  <Image source={{ uri: pl.coverUrl }} style={styles.savedCover} resizeMode="cover" />
                ) : (
                  <View style={[styles.savedCover, styles.savedCoverFallback]}>
                    <Ionicons name="list" size={13} color={colors.textDim} />
                  </View>
                )}
                <View style={styles.savedMeta}>
                  <Text numberOfLines={1} style={styles.savedTitle}>
                    {pl.title}
                  </Text>
                  <Text style={styles.savedSub}>
                    {pl.entries.length} TRACKS · SYNCED {new Date(pl.syncedAt).toLocaleDateString()}
                  </Text>
                </View>
                <Pressable style={styles.savedBtn} onPress={() => props.onPlaySaved(pl)} disabled={props.busy}>
                  <Ionicons name="play" size={13} color={colors.bg} />
                </Pressable>
                <Pressable style={styles.syncBtn} onPress={() => props.onSync(pl)} disabled={props.busy}>
                  <Text style={styles.syncBtnText}>SYNC NOW</Text>
                </Pressable>
                <Pressable hitSlop={8} onPress={() => props.onRemove(pl.id)}>
                  <Ionicons name="trash-outline" size={15} color={colors.textFaint} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },

  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 10,
    paddingHorizontal: 14,
    height: 46,
    borderRadius: radius.lg,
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
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  chipAccent: { borderColor: colors.accent, backgroundColor: colors.accent },
  chipError: { borderColor: colors.danger },
  chipText: { fontFamily: fonts.bodyMedium, fontSize: 11.5, letterSpacing: 0.8, color: colors.textDim },
  chipTextAccent: { fontFamily: fonts.bodyBold, fontSize: 11.5, letterSpacing: 0.8, color: colors.bg },
  chipTextError: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.danger },
  sortChip: { borderColor: colors.accent },

  actBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 7, 9, 0.86)',
    justifyContent: 'center',
    paddingHorizontal: 26,
  },
  actCard: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
  },
  actHeadRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  actTitle: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 1.4, color: colors.text, flex: 1 },
  actSub: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textFaint, marginTop: 4, marginBottom: 8 },
  actRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 13,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  actRowText: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text, flex: 1 },
  actEmpty: { fontFamily: fonts.monoRegular, fontSize: 10.5, color: colors.textFaint, paddingVertical: 14, textAlign: 'center' },
  createRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  createInput: {
    flex: 1,
    fontFamily: fonts.monoRegular,
    fontSize: 12,
    color: colors.text,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  createBtn: {
    paddingHorizontal: 16,
    justifyContent: 'center',
    borderRadius: radius.md,
    backgroundColor: colors.accent,
  },
  createBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1, color: colors.bg },
  editSaveBtn: {
    marginTop: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    paddingVertical: 13,
  },
  listStatus: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    letterSpacing: 1.3,
    color: colors.textFaint,
    paddingHorizontal: 18,
    paddingBottom: 6,
  },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  statRank: { fontFamily: fonts.mono, fontSize: 11, color: colors.accent, width: 18, textAlign: 'center' },
  statTitle: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.text },
  statPlays: { fontFamily: fonts.mono, fontSize: 11, color: colors.textDim },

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
    gap: 12,
    height: 76,
    paddingHorizontal: 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  rowActive: { backgroundColor: 'transparent' },
  rowSelected: { backgroundColor: 'rgba(255,107,0,0.12)', borderColor: colors.accent },
  bulkBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  bulkCount: { fontFamily: fonts.mono, fontSize: 10, color: colors.textDim, marginRight: 'auto' },
  bulkAction: { borderWidth: 1, borderColor: colors.hairline, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 7 },
  bulkDelete: { borderColor: colors.danger },
  bulkActionText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 0.8, color: colors.text },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 10,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  badgeImg: { width: 56, height: 56 },
  badgeIndexText: { fontFamily: fonts.mono, fontSize: 12, color: colors.textDim },
  eqBadge: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 3, backgroundColor: colors.accentSoft },
  eqBar: { width: 4, borderRadius: 2, backgroundColor: colors.accent },
  rowMeta: { flex: 1 },
  rowTitle: { fontFamily: fonts.bodyBold, fontSize: 16, color: colors.text },
  rowArtist: { fontFamily: fonts.body, fontSize: 12.5, color: colors.textDim, marginTop: 2 },
  rowTime: { fontFamily: fonts.body, fontSize: 13.5, color: colors.textDim },
  heartBtn: { padding: 4 },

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
  resultBtns: { flexDirection: 'row', gap: 8 },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 42,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: colors.cyan,
  },
  saveBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.4, color: colors.bg },
  savedBox: { gap: 6, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 10 },
  savedHead: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.6, color: colors.textDim },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  savedCover: { width: 34, height: 34, borderRadius: 6, backgroundColor: colors.bg },
  savedCoverFallback: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.hairline },
  savedMeta: { flex: 1 },
  savedTitle: { fontFamily: fonts.bodyMedium, fontSize: 12.5, color: colors.text },
  savedSub: { fontFamily: fonts.monoRegular, fontSize: 8.5, letterSpacing: 0.6, color: colors.textFaint, marginTop: 1 },
  savedBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  syncBtn: {
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: radius.sm,
    backgroundColor: colors.cyanSoft,
    borderWidth: 1,
    borderColor: colors.cyan,
  },
  syncBtnText: { fontFamily: fonts.mono, fontSize: 8.5, letterSpacing: 0.8, color: colors.cyan },
});
