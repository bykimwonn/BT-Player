// ─── ENGINE 1: Playlist Arranger — drag reorder, quick actions, auto-favorites ─
// ≡ handle per row (react-native-draggable-flatlist), Move to Top/Bottom/
// Remove quick actions, tap to play in saved track order with queue repeat,
// and the pinned "Everyday Favorites (Auto)" card regenerated every
// 24h from SQLite telemetry (play_count * completion_rate + recency boost).

import React, { useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import DraggableFlatList, { ScaleDecorator } from 'react-native-draggable-flatlist';
import { Ionicons } from '@expo/vector-icons';
import {
  getAutoFavorites,
  getLastAutoGen,
  movePlaylist,
  movePlaylistToBottom,
  movePlaylistToTop,
  regenerateAutoFavorites,
  removePlaylist,
  savePlaylists,
  type Playlist,
} from '../stores/playlistStore';
import { getPlaylists } from '../stores/playlistStore';
import { useLibrary, type LibraryTrack } from '../stores/libraryStore';
import type { QueueItem } from '../stores/playerStore';
import { btPlayer } from '../native/btPlayer';
import { playAudioQueue, ensureVisualizer } from '../hooks/useEngine';
import { fmt } from './WaveformScrubber';
import { colors, fonts, radius } from '../theme';

function toQueue(tracks: LibraryTrack[]): QueueItem[] {
  return tracks.map((t) => ({
    id: t.id,
    uri: t.uri,
    title: t.title,
    artist: t.artist,
    durationMs: t.durationMs,
  }));
}

export function PlaylistArranger() {
  const library = useLibrary((s) => s.tracks);
  const [playlists, setPlaylists] = useState<Playlist[]>(() => getPlaylists());
  const [autoIds, setAutoIds] = useState<string[]>(() => getAutoFavorites());
  const [autoStamp, setAutoStamp] = useState<number>(() => getLastAutoGen());
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<Playlist | null>(null);
  const [arranging, setArranging] = useState<Playlist | null>(null);

  const libraryById = useMemo(() => {
    const map = new Map<string, LibraryTrack>();
    for (const t of library) map.set(t.id, t);
    return map;
  }, [library]);

  const refreshAuto = useCallback(async (force: boolean) => {
    const ids = await regenerateAutoFavorites(force);
    setAutoIds(ids);
    setAutoStamp(getLastAutoGen());
  }, []);

  React.useEffect(() => {
    void refreshAuto(false);
  }, [refreshAuto]);

  const playIds = (ids: string[]) => {
    // Playlist order is user-defined, just like the visible ALL library order.
    // Repeat All then loops this exact queue rather than a temporary shuffle.
    const orderedTracks = ids
      .map((id) => libraryById.get(id))
      .filter((t): t is LibraryTrack => !!t);
    if (orderedTracks.length === 0) return;
    playAudioQueue(toQueue(orderedTracks), 0, 0);
    void btPlayer.setRepeatMode(1);
    void ensureVisualizer();
  };

  const persist = (next: Playlist[]) => {
    setPlaylists(next);
    savePlaylists(next);
  };

  const addPlaylist = () => {
    const name = newName.trim();
    if (!name) return;
    const pl: Playlist = {
      id: `pl-${Date.now()}`,
      name: name.toUpperCase(),
      trackIds: [],
      updatedAt: Date.now(),
    };
    persist([...playlists, pl]);
    setNewName('');
  };

  const saveTracks = (pl: Playlist, ids: string[]) => {
    const next = playlists.map((p) =>
      p.id === pl.id ? { ...p, trackIds: ids, updatedAt: Date.now() } : p
    );
    persist(next);
    setEditing(null);
  };

  const autoTotal = autoIds.reduce(
    (sum, id) => sum + (libraryById.get(id)?.durationMs ?? 0),
    0
  );

  return (
    <View style={styles.wrap}>
      {/* Pinned Daily Auto-Favorites */}
      <View style={styles.autoCard}>
        <Pressable style={styles.autoMain} onPress={() => playIds(autoIds)}>
          <View style={styles.autoDisc}>
            <Ionicons name="sparkles" size={18} color={colors.accent} />
          </View>
          <View style={styles.autoMeta}>
            <Text style={styles.autoTitle}>EVERYDAY FAVORITES (AUTO)</Text>
            <Text style={styles.autoSub}>
              {autoIds.length > 0
                ? `${autoIds.length} TRACKS · ${fmt(autoTotal)} · DAILY`
                : 'RANKING YOUR PLAY HISTORY…'}
            </Text>
          </View>
          <Ionicons name="play" size={20} color={colors.accent} />
        </Pressable>
        <Pressable
          style={styles.autoRefresh}
          onPress={() => void refreshAuto(true)}
          hitSlop={8}
        >
          <Ionicons name="refresh" size={16} color={colors.textDim} />
        </Pressable>
        <Text style={styles.autoStamp}>
          {autoStamp > 0
            ? new Date(autoStamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })
            : '—'}
        </Text>
      </View>

      {/* New playlist */}
      <View style={styles.newRow}>
        <TextInput
          value={newName}
          onChangeText={setNewName}
          placeholder="NEW PLAYLIST NAME"
          placeholderTextColor={colors.textFaint}
          style={styles.newInput}
          autoCapitalize="characters"
          returnKeyType="done"
          onSubmitEditing={addPlaylist}
        />
        <Pressable style={styles.newBtn} onPress={addPlaylist}>
          <Ionicons name="add" size={18} color={colors.accent} />
          <Text style={styles.newBtnText}>CREATE</Text>
        </Pressable>
      </View>

      <DraggableFlatList
        data={playlists}
        keyExtractor={(p) => p.id}
        onDragEnd={({ data }) => persist(data)}
        containerStyle={styles.list}
        contentContainerStyle={styles.listContent}
        renderItem={({ item, drag, isActive, getIndex }) => (
          <ScaleDecorator>
            <View style={[styles.row, isActive && styles.rowActive]}>
              <Pressable
                onLongPress={drag}
                delayLongPress={150}
                disabled={isActive}
                style={styles.handle}
                hitSlop={6}
              >
                <Ionicons name="reorder-three" size={22} color={colors.textDim} />
              </Pressable>
              <Pressable style={styles.rowMain} onPress={() => playIds(item.trackIds)}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={styles.rowSub}>
                  {item.trackIds.length} TRACKS ·{' '}
                  {fmt(
                    item.trackIds.reduce(
                      (sum, id) => sum + (libraryById.get(id)?.durationMs ?? 0),
                      0
                    )
                  )}
                </Text>
              </Pressable>
              <View style={styles.rowActions}>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => {
                    const idx = getIndex() ?? 0;
                    movePlaylist(idx, Math.max(0, idx - 1));
                    setPlaylists(getPlaylists());
                  }}
                >
                  <Ionicons name="chevron-up" size={16} color={colors.textDim} />
                </Pressable>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => {
                    const idx = getIndex() ?? 0;
                    movePlaylist(idx, idx + 1);
                    setPlaylists(getPlaylists());
                  }}
                >
                  <Ionicons name="chevron-down" size={16} color={colors.textDim} />
                </Pressable>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => setEditing(item)}
                >
                  <Ionicons name="create-outline" size={16} color={colors.textDim} />
                </Pressable>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => setArranging(playlists.find((p) => p.id === item.id) ?? item)}
                >
                  <Ionicons name="reorder-two-outline" size={16} color={colors.cyan} />
                </Pressable>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => {
                    movePlaylistToTop(item.id);
                    setPlaylists(getPlaylists());
                  }}
                >
                  <Ionicons name="arrow-up" size={16} color={colors.textDim} />
                </Pressable>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => {
                    movePlaylistToBottom(item.id);
                    setPlaylists(getPlaylists());
                  }}
                >
                  <Ionicons name="arrow-down" size={16} color={colors.textDim} />
                </Pressable>
                <Pressable
                  style={styles.actBtn}
                  hitSlop={4}
                  onPress={() => {
                    removePlaylist(item.id);
                    setPlaylists(getPlaylists());
                  }}
                >
                  <Ionicons name="trash-outline" size={16} color={colors.danger} />
                </Pressable>
              </View>
            </View>
          </ScaleDecorator>
        )}
      />

      {playlists.length === 0 ? (
        <Text style={styles.empty}>NO PLAYLISTS YET — CREATE ONE ABOVE</Text>
      ) : null}

      {editing ? (
        <TrackPicker
          playlist={editing}
          library={library}
          onSave={(ids) => saveTracks(editing, ids)}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {arranging ? (
        <SongsArranger
          playlist={arranging}
          libraryById={libraryById}
          onSave={(ids) => {
            saveTracks(arranging, ids);
            setArranging(null);
          }}
          onClose={() => setArranging(null)}
        />
      ) : null}
    </View>
  );
}

/**
 * Arrange the songs INSIDE a playlist: drag to reorder, ✕ to remove,
 * save writes the exact order back to the store.
 */
function SongsArranger({
  playlist,
  libraryById,
  onSave,
  onClose,
}: {
  playlist: Playlist;
  libraryById: Map<string, LibraryTrack>;
  onSave: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [ids, setIds] = useState<string[]>(playlist.trackIds);
  const rows = useMemo(
    () =>
      ids.map((id) => {
        const t = libraryById.get(id);
        return {
          id,
          title: t?.title ?? 'MISSING TRACK',
          sub: t ? `${t.artist} · ${fmt(t.durationMs)}` : id,
        };
      }),
    [ids, libraryById]
  );

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHead}>
            <Text style={styles.modalTitle} numberOfLines={1}>
              ARRANGE · {playlist.name}
            </Text>
            <Pressable hitSlop={8} onPress={onClose}>
              <Ionicons name="close" size={22} color={colors.textDim} />
            </Pressable>
          </View>
          <Text style={styles.modalHint}>HOLD ≡ AND DRAG · TAP ✕ TO REMOVE</Text>
          <DraggableFlatList
            data={rows}
            keyExtractor={(r) => r.id}
            onDragEnd={({ data }) => setIds(data.map((d) => d.id))}
            style={{ maxHeight: 420 }}
            renderItem={({ item, drag, isActive }) => (
              <ScaleDecorator>
                <View style={[styles.pickRow, isActive && styles.pickRowActive]}>
                  <Pressable
                    onLongPress={drag}
                    delayLongPress={120}
                    disabled={isActive}
                    hitSlop={6}
                    style={{ paddingHorizontal: 4 }}
                  >
                    <Ionicons name="reorder-three" size={22} color={colors.textDim} />
                  </Pressable>
                  <Pressable
                    style={styles.pickMeta}
                    onPress={() => {
                      const playable = rows
                        .map((row) => libraryById.get(row.id))
                        .filter((track): track is LibraryTrack => !!track);
                      const selectedIndex = playable.findIndex((track) => track.id === item.id);
                      if (selectedIndex >= 0) {
                        playAudioQueue(toQueue(playable), selectedIndex, 0);
                        void ensureVisualizer();
                      }
                    }}
                  >
                    <Text style={styles.pickTitle} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Text style={styles.pickSub} numberOfLines={1}>
                      {item.sub} · TAP TO PLAY
                    </Text>
                  </Pressable>
                  <Pressable
                    hitSlop={6}
                    onPress={() => setIds((prev) => prev.filter((x) => x !== item.id))}
                  >
                    <Ionicons name="remove-circle-outline" size={20} color={colors.danger} />
                  </Pressable>
                </View>
              </ScaleDecorator>
            )}
          />
          <Pressable style={styles.saveBtn} onPress={() => onSave(ids)}>
            <Text style={styles.saveBtnText}>SAVE ORDER ({ids.length} TRACKS)</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** Add/remove library tracks inside a playlist (≡ edit sheet). */
function TrackPicker({
  playlist,
  library,
  onSave,
  onClose,
}: {
  playlist: Playlist;
  library: LibraryTrack[];
  onSave: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(playlist.trackIds));
  const [query, setQuery] = useState('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return library;
    return library.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.filename ?? '').toLowerCase().includes(q)
    );
  }, [library, query]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHead}>
            <Text style={styles.modalTitle}>{playlist.name}</Text>
            <Pressable hitSlop={8} onPress={onClose}>
              <Ionicons name="close" size={22} color={colors.textDim} />
            </Pressable>
          </View>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="SEARCH TRACKS…"
            placeholderTextColor={colors.textFaint}
            style={styles.modalSearch}
          />
          <FlatList
            data={rows}
            keyExtractor={(t) => t.id}
            style={styles.modalList}
            renderItem={({ item }) => {
              const on = selected.has(item.id);
              return (
                <Pressable style={styles.pickRow} onPress={() => toggle(item.id)}>
                  <Ionicons
                    name={on ? 'checkbox' : 'square-outline'}
                    size={20}
                    color={on ? colors.accent : colors.textFaint}
                  />
                  <View style={styles.pickMeta}>
                    <Text style={styles.pickTitle} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Text style={styles.pickSub} numberOfLines={1}>
                      {item.artist} · {fmt(item.durationMs)}
                    </Text>
                  </View>
                </Pressable>
              );
            }}
          />
          <Pressable
            style={styles.saveBtn}
            onPress={() => onSave([...selected])}
          >
            <Text style={styles.saveBtnText}>
              SAVE {selected.size} TRACKS
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  autoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: radius.md,
    backgroundColor: 'rgba(22,26,34,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  autoMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  autoDisc: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,107,0,0.14)',
  },
  autoMeta: { flex: 1 },
  autoTitle: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 1.2,
  },
  autoSub: {
    color: colors.textDim,
    fontFamily: fonts.monoRegular,
    fontSize: 10,
    marginTop: 2,
    letterSpacing: 0.6,
  },
  autoRefresh: { paddingHorizontal: 8 },
  autoStamp: {
    color: colors.textFaint,
    fontFamily: fonts.monoRegular,
    fontSize: 9,
    width: 46,
    textAlign: 'right',
  },
  newRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginTop: 10 },
  newInput: {
    flex: 1,
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 14,
    backgroundColor: 'rgba(22,26,34,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    color: colors.text,
    fontFamily: fonts.monoRegular,
    fontSize: 12,
    letterSpacing: 1,
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 19,
    backgroundColor: 'rgba(255,107,0,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,0,0.4)',
  },
  newBtnText: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 1,
  },
  list: { flex: 1, marginTop: 10 },
  listContent: { paddingHorizontal: 16, paddingBottom: 24, gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.md,
    backgroundColor: 'rgba(22,26,34,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  rowActive: {
    borderColor: 'rgba(255,107,0,0.55)',
    backgroundColor: 'rgba(30,24,18,0.9)',
  },
  handle: { paddingHorizontal: 6, paddingVertical: 6 },
  rowMain: { flex: 1, paddingHorizontal: 6 },
  rowTitle: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 13,
    letterSpacing: 0.6,
  },
  rowSub: {
    color: colors.textDim,
    fontFamily: fonts.monoRegular,
    fontSize: 10,
    marginTop: 2,
  },
  rowActions: { flexDirection: 'row', alignItems: 'center' },
  actBtn: { paddingHorizontal: 7, paddingVertical: 6 },
  empty: {
    color: colors.textFaint,
    fontFamily: fonts.monoRegular,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 18,
    letterSpacing: 1,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6,7,9,0.82)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    height: '78%',
    backgroundColor: '#0B0D12',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 20,
  },
  modalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 14,
    letterSpacing: 1.4,
  },
  modalSearch: {
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 14,
    marginTop: 12,
    backgroundColor: 'rgba(22,26,34,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    color: colors.text,
    fontFamily: fonts.monoRegular,
    fontSize: 12,
  },
  modalList: { flex: 1, marginTop: 10 },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.06)',
  },
  pickRowActive: {
    backgroundColor: 'rgba(255,107,0,0.10)',
    borderRadius: 8,
  },
  modalHint: {
    fontFamily: fonts.monoRegular,
    fontSize: 9,
    letterSpacing: 1,
    color: colors.textFaint,
    marginBottom: 8,
  },
  pickMeta: { flex: 1 },
  pickTitle: { color: colors.text, fontFamily: fonts.bodyMedium, fontSize: 13 },
  pickSub: { color: colors.textDim, fontFamily: fonts.monoRegular, fontSize: 10, marginTop: 1 },
  saveBtn: {
    marginTop: 12,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,107,0,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,0,0.5)',
  },
  saveBtnText: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 1.6,
  },
});
