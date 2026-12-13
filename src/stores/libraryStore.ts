import { create } from 'zustand';
import { useSettings } from './settingsStore';

export type LibraryTrack = {
  id: string;
  uri: string;
  title: string;
  artist: string;
  durationMs: number;
  filename: string;
  createdAt: number;
};

export type ScanState = 'idle' | 'scanning' | 'done' | 'error';

type LibraryState = {
  tracks: LibraryTrack[];
  scanState: ScanState;
  excludedCount: number;
  scanError: string | null;
  setTracks: (t: LibraryTrack[], excluded: number) => void;
  setScanState: (s: ScanState, err?: string | null) => void;
};

export const useLibrary = create<LibraryState>((set) => ({
  tracks: [],
  scanState: 'idle',
  excludedCount: 0,
  scanError: null,
  setTracks: (tracks, excludedCount) => set({ tracks, excludedCount, scanState: 'done', scanError: null }),
  setScanState: (scanState, scanError = null) => set({ scanState, scanError }),
}));

/**
 * Smart Gatekeeper: filename-based exclusions + minimum duration filter.
 * Runs over the MediaStore result before anything reaches the UI or the queue.
 */
export function gatekeep(
  raw: { id: string; uri: string; title: string; artist: string; durationMs: number; filename: string; createdAt: number }[],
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
