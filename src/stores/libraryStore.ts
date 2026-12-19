import { create } from 'zustand';
import { createMMKV } from 'react-native-mmkv';
import { useSettings } from './settingsStore';

const mmkv = createMMKV({ id: 'bt-library' });
const loadRemoved = (): string[] => {
  try {
    return JSON.parse(mmkv.getString('removedIds') ?? '[]') as string[];
  } catch {
    return [];
  }
};

function loadCachedTracks(): LibraryTrack[] {
  try {
    const parsed = JSON.parse(mmkv.getString('tracks-v1') ?? '[]') as LibraryTrack[];
    if (!Array.isArray(parsed)) return [];
    const removed = new Set(loadRemoved());
    return parsed.filter((track) => track && typeof track.id === 'string' && typeof track.uri === 'string' && !removed.has(track.id));
  } catch {
    return [];
  }
}

export type LibraryTrack = {
  id: string;
  uri: string;
  title: string;
  artist: string;
  durationMs: number;
  filename: string;
  createdAt: number;
  /** MediaStore file modification time in milliseconds, when available. */
  modifiedAt?: number;
};

export type ScanState = 'idle' | 'scanning' | 'done' | 'error';

type LibraryState = {
  tracks: LibraryTrack[];
  scanState: ScanState;
  excludedCount: number;
  scanError: string | null;
  /** Persisted MediaStore ids the user deleted — survives rescans. */
  removedIds: string[];
  setTracks: (t: LibraryTrack[], excluded: number) => void;
  setScanState: (s: ScanState, err?: string | null) => void;
  removeTrack: (id: string) => void;
  /** Local mirror after a MediaStore title/artist edit. */
  updateTrackMeta: (id: string, title: string, artist: string) => void;
};

export const useLibrary = create<LibraryState>((set) => ({
  tracks: loadCachedTracks(),
  scanState: 'idle',
  excludedCount: 0,
  scanError: null,
  removedIds: loadRemoved(),
  setTracks: (tracks, excludedCount) =>
    set((s) => {
      const removed = new Set(s.removedIds);
      const visibleTracks = tracks.filter((t) => !removed.has(t.id));
      try {
        mmkv.set('tracks-v1', JSON.stringify(visibleTracks));
      } catch {
        // Keep the in-memory scan result even if storage is full.
      }
      return { tracks: visibleTracks, excludedCount, scanState: 'done', scanError: null };
    }),
  setScanState: (scanState, scanError = null) => set({ scanState, scanError }),
  removeTrack: (id) =>
    set((s) => {
      const removedIds = s.removedIds.includes(id) ? s.removedIds : [...s.removedIds, id];
      try {
        mmkv.set('removedIds', JSON.stringify(removedIds));
      } catch {
        /* non-fatal — id stays for this session only */
      }
      return { removedIds, tracks: s.tracks.filter((t) => t.id !== id) };
    }),
  updateTrackMeta: (id, title, artist) =>
    set((s) => ({
      tracks: s.tracks.map((t) => (t.id === id ? { ...t, title, artist } : t)),
    })),
}));

/**
 * Smart Gatekeeper: filename-based exclusions + minimum duration filter.
 * Runs over the MediaStore result before anything reaches the UI or the queue.
 */
export function gatekeep(
  raw: { id: string; uri: string; title: string; artist: string; durationMs: number; filename: string; createdAt: number; modifiedAt?: number }[],
  opts: { minDurationSec: number; excludeWhatsApp: boolean; excludeCallRecordings: boolean; excludeStatus: boolean }
): { accepted: LibraryTrack[]; excluded: number } {
  const nameOf = (t: { filename: string; title: string }) => (t.filename || t.title || '').toLowerCase();
  const accepted: LibraryTrack[] = [];
  let excluded = 0;
  for (const t of raw) {
    const name = nameOf(t);
    const durationOk = t.durationMs >= opts.minDurationSec * 1000;
    const excludedByRule =
      (opts.excludeWhatsApp && (name.includes('whatsapp') || name.includes('wa-') || name.includes('wa '))) ||
      (opts.excludeCallRecordings &&
        (name.includes('call recording') || name.includes('call_recording') || name.includes('callrec'))) ||
      (opts.excludeStatus &&
        (name.includes('status') || name.includes('ptt-') || name.includes('ptt ')));

    if (!durationOk || excludedByRule) {
      excluded++;
      continue;
    }
    accepted.push(t);
  }
  accepted.sort((a, b) => a.title.localeCompare(b.title));
  return { accepted, excluded };
}

export function currentGatekeeperOpts() {
  const s = useSettings.getState();
  return {
    minDurationSec: s.minDurationSec,
    excludeWhatsApp: s.excludeWhatsApp,
    excludeCallRecordings: s.excludeCallRecordings,
    excludeStatus: s.excludeStatus,
  };
}
