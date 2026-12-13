// ─── ENGINE 1: playlists, smart shuffle, daily auto-favorites ─────────────────
// Persistence in MMKV (survives reload). Play telemetry (play_count,
// completion_rate, last_played, time-of-day bucket) is written natively to
// SQLite via btPlayer.trackRecord and read back through dailyFavorites().

import { createMMKV } from 'react-native-mmkv';
import { btPlayer } from '../native/btPlayer';
import { useLibrary, type LibraryTrack } from './libraryStore';

const mmkv = createMMKV({ id: 'bt-playlists' });

const HISTORY_LIMIT = 30; // remembered by smart shuffle
export const FAVORITES_AUTO_ID = 'everyday-favorites-auto';

export type Playlist = {
  id: string;
  name: string;
  trackIds: string[];
  updatedAt: number;
  auto?: boolean;
};

type PersistShape = {
  playlists: Playlist[];
  lastPlayed: string[]; // last 30 track ids, newest first
  lastAutoGen: number;
  autoFavorites: string[]; // track ids ranked by telemetry
};

const DEFAULTS: PersistShape = {
  playlists: [],
  lastPlayed: [],
  lastAutoGen: 0,
  autoFavorites: [],
};

function load(): PersistShape {
  try {
    const raw = mmkv.getString('state');
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<PersistShape>;
    return {
      playlists: parsed.playlists ?? [],
      lastPlayed: parsed.lastPlayed ?? [],
      lastAutoGen: parsed.lastAutoGen ?? 0,
      autoFavorites: parsed.autoFavorites ?? [],
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(state: PersistShape): void {
  try {
    mmkv.set('state', JSON.stringify(state));
  } catch {
    /* storage full / closed — never crash the player */
  }
}

export function getPlaylists(): Playlist[] {
  return load().playlists;
}

export function getLastPlayed(): string[] {
  return load().lastPlayed;
}

export function getAutoFavorites(): string[] {
  return load().autoFavorites;
}

export function getLastAutoGen(): number {
  return load().lastAutoGen;
}

export function savePlaylists(playlists: Playlist[]): void {
  const state = load();
  save({ ...state, playlists });
}

/** Remember a finished/skipped track for the non-repeating smart shuffle. */
export function pushHistory(trackId: string): void {
  if (!trackId) return;
  const state = load();
  const next = [trackId, ...state.lastPlayed.filter((id) => id !== trackId)].slice(
    0,
    HISTORY_LIMIT
  );
  save({ ...state, lastPlayed: next });
}

/**
 * True non-repeating Fisher–Yates shuffle that avoids the last 30 played
 * tracks whenever the pool is large enough to allow it.
 */
export function smartShuffle(tracks: LibraryTrack[]): LibraryTrack[] {
  const recent = new Set(getLastPlayed());
  const avoid = tracks.length > HISTORY_LIMIT * 2;
  const fresh = avoid ? tracks.filter((t) => !recent.has(t.id)) : tracks.slice();
  const rest = avoid ? tracks.filter((t) => recent.has(t.id)) : [];
  const pool = fresh.length > 0 ? fresh : rest.length > 0 ? rest : tracks.slice();
  const out = pool.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  if (avoid && rest.length > 0) return [...out, ...rest];
  return out;
}

/** Move a playlist row (≡ handle drag) to a new absolute index. */
export function movePlaylist(fromIndex: number, toIndex: number): void {
  const state = load();
  const list = state.playlists.slice();
  if (fromIndex < 0 || fromIndex >= list.length) return;
  const clamped = Math.max(0, Math.min(list.length - 1, toIndex));
  const [row] = list.splice(fromIndex, 1);
  list.splice(clamped, 0, row);
  save({ ...state, playlists: list });
}

/** Quick actions on a playlist row. */
export function movePlaylistToTop(id: string): void {
  const state = load();
  const list = state.playlists.slice();
  const idx = list.findIndex((p) => p.id === id);
  if (idx <= 0) return;
  const [row] = list.splice(idx, 1);
  list.unshift(row);
  save({ ...state, playlists: list });
}

export function movePlaylistToBottom(id: string): void {
  const state = load();
  const list = state.playlists.slice();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0 || idx === list.length - 1) return;
  const [row] = list.splice(idx, 1);
  list.push(row);
  save({ ...state, playlists: list });
}

export function removePlaylist(id: string): void {
  const state = load();
  save({ ...state, playlists: state.playlists.filter((p) => p.id !== id) });
}

export function upsertPlaylist(playlist: Playlist): void {
  const state = load();
  const list = state.playlists.slice();
  const idx = list.findIndex((p) => p.id === playlist.id);
  if (idx >= 0) list[idx] = { ...playlist, updatedAt: Date.now() };
  else list.push({ ...playlist, updatedAt: Date.now() });
  save({ ...state, playlists: list });
}

const DAY_MS = 86_400_000;

/**
 * Regenerate the pinned "Everyday Favorites (Auto)" ranking every 24h
 * (midnight rollover) or when the caller forces it. Ranked natively by
 * play_count * completion_rate + recency_boost.
 */
export async function regenerateAutoFavorites(force = false): Promise<string[]> {
  const state = load();
  const stale = Date.now() - state.lastAutoGen > DAY_MS;
  if (!force && !stale && state.autoFavorites.length > 0) return state.autoFavorites;
  try {
    const rows = await btPlayer.dailyFavorites(60);
    const library = useLibrary.getState().tracks;
    const known = new Set(library.map((t) => t.id));
    const ids = rows
      .map((r) => r.trackId)
      .filter((id) => known.has(id))
      .slice(0, 50);
    if (ids.length > 0) {
      save({ ...state, autoFavorites: ids, lastAutoGen: Date.now() });
      return ids;
    }
    if (state.autoFavorites.length > 0 && !force) return state.autoFavorites;
    save({ ...state, lastAutoGen: Date.now() });
    return state.autoFavorites;
  } catch {
    return state.autoFavorites;
  }
}
