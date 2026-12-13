import { create } from 'zustand';
import type { PlaybackState, TrackInfo } from '../native/btPlayer';

export type QueueItem = {
  id: string;
  uri: string;
  title: string;
  artist: string;
  durationMs: number;
};

export type PlayerState = {
  ready: boolean;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  index: number;
  queue: QueueItem[];
  shuffle: boolean;
  repeatMode: number;
  crossfadeMs: number;
  sleepRemainingMs: number;
  abLoopA: number;
  abLoopB: number;
  current: Partial<TrackInfo> | null;
  audioSessionId: number;
  dspAttachedTo: 'music' | 'video' | 'none';
  error: string | null;
};

type PlayerActions = {
  applyNativeState: (s: PlaybackState) => void;
  setCurrent: (t: Partial<TrackInfo> | null) => void;
  setQueue: (q: QueueItem[]) => void;
  setAudioSession: (id: number) => void;
  setDspTarget: (t: 'music' | 'video' | 'none') => void;
  setError: (m: string | null) => void;
  reset: () => void;
};

const initial: PlayerState = {
  ready: false,
  playing: false,
  positionMs: 0,
  durationMs: 0,
  index: -1,
  queue: [],
  shuffle: false,
  repeatMode: 0,
  crossfadeMs: 0,
  sleepRemainingMs: -1,
  abLoopA: -1,
  abLoopB: -1,
  current: null,
  audioSessionId: 0,
  dspAttachedTo: 'none',
  error: null,
};

export const usePlayer = create<PlayerState & PlayerActions>((set) => ({
  ...initial,
  applyNativeState: (s) =>
    set({
      ready: true,
      playing: s.playing,
      positionMs: s.positionMs,
      durationMs: s.durationMs,
      index: s.index,
      shuffle: s.shuffle,
      repeatMode: s.repeatMode,
      crossfadeMs: s.crossfadeMs,
      sleepRemainingMs: s.sleepRemainingMs,
      abLoopA: s.abLoopA,
      abLoopB: s.abLoopB,
    }),
  setCurrent: (t) => set({ current: t }),
  setQueue: (q) => set({ queue: q }),
  setAudioSession: (id) => set({ audioSessionId: id }),
  setDspTarget: (t) => set({ dspAttachedTo: t }),
  setError: (m) => set({ error: m }),
  reset: () => set({ ...initial }),
}));
