import { create } from 'zustand';

export type VideoItem = {
  id: string;
  uri: string;
  title: string;
  durationMs: number;
  source: 'local' | 'share' | 'feed';
};

type VideoState = {
  queue: VideoItem[];
  index: number;
  /** Ghost Mode: expo-video paused at this position while native audio plays. */
  ghostActive: boolean;
  ghostPositionMs: number;
  ghostTrackId: string | null;
  theaterHudVisible: boolean;
  subtitlePath: string | null;
  subtitleSyncSec: number;
  speed: number;
  pipActive: boolean;
};

type VideoActions = {
  setQueue: (q: VideoItem[], index?: number) => void;
  setIndex: (i: number) => void;
  enterGhost: (positionMs: number, trackId: string) => void;
  exitGhost: () => void;
  setHud: (v: boolean) => void;
  setSubtitles: (path: string | null) => void;
  setSubtitleSync: (sec: number) => void;
  setSpeed: (v: number) => void;
  setPip: (v: boolean) => void;
};

export const useVideo = create<VideoState & VideoActions>((set) => ({
  queue: [],
  index: 0,
  ghostActive: false,
  ghostPositionMs: 0,
  ghostTrackId: null,
  theaterHudVisible: true,
  subtitlePath: null,
  subtitleSyncSec: 0,
  speed: 1,
  pipActive: false,

  setQueue: (queue, index = 0) => set({ queue, index }),
  setIndex: (index) => set({ index }),
  enterGhost: (ghostPositionMs, ghostTrackId) =>
    set({ ghostActive: true, ghostPositionMs, ghostTrackId, theaterHudVisible: false }),
  exitGhost: () => set({ ghostActive: false, ghostPositionMs: 0, ghostTrackId: null }),
  setHud: (theaterHudVisible) => set({ theaterHudVisible }),
  setSubtitles: (subtitlePath) => set({ subtitlePath }),
  setSubtitleSync: (subtitleSyncSec) => set({ subtitleSyncSec }),
  setSpeed: (speed) => set({ speed }),
  setPip: (pipActive) => set({ pipActive }),
}));
