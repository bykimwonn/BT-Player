// ─── ENGINE 2: expo-video-compatible shim over the native FFmpeg video engine ──
// The Gesture Theater keeps its exact player API (addListener / play / pause /
// seekBy / replace / currentTime / duration / playbackRate / playing) while the
// surface is the native BtVideoView (NextLib FFmpeg renderers — avi, wmv, flv,
// m2ts, vob, ogv, dts/ac3/wma/… all decode natively).

import { btPlayer } from '../native/btPlayer';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (e: any) => void;
type Sub = { remove: () => void };

export type TheaterVideoPlayer = {
  addListener(event: string, cb: Handler): Sub;
  play(): void;
  pause(): void;
  seekBy(deltaSec: number): void;
  replace(uri: string): void;
  readonly playing: boolean;
  currentTime: number;
  readonly duration: number;
  playbackRate: number;
  readonly videoSize: { width: number; height: number; rotationDegrees: number; pixelRatio: number };
  release(): void;
};

/**
 * Open `uri` on the shared native VideoEngine and expose the expo-video
 * event/method surface the theater already drives. One instance at a time
 * (the theater is a single-item stack screen).
 */
export function createTheaterPlayer(
  uri: string,
  autoplay: boolean,
  rate: number
): TheaterVideoPlayer {
  const handlers = new Map<string, Set<Handler>>();
  let state = { positionMs: 0, durationMs: 0, isPlaying: false, ended: false };
  let currentVideoSize = { width: 0, height: 0, rotationDegrees: 0, pixelRatio: 1 };
  let currentRate = rate;
  let closed = false;

  const emit = (event: string, payload: unknown) => {
    const set = handlers.get(event);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        cb(payload);
      } catch {
        /* one bad listener must not break playback events */
      }
    }
  };

  const sub = btPlayer.onVideoState((e) => {
    if (closed) return;
    if (e.type === 'error') {
      emit('statusChange', { status: 'error' });
      return;
    }
    const prevPlaying = state.isPlaying;
    const prevEnded = state.ended;
    state = {
      positionMs: e.positionMs ?? 0,
      durationMs: e.durationMs ?? 0,
      isPlaying: !!e.isPlaying,
      ended: !!e.ended,
    };
    const nextVideoSize = {
      width: Math.max(0, e.videoWidth ?? 0),
      height: Math.max(0, e.videoHeight ?? 0),
      rotationDegrees: ((e.videoRotationDegrees ?? 0) % 360 + 360) % 360,
      pixelRatio: Number.isFinite(e.pixelWidthHeightRatio) && (e.pixelWidthHeightRatio ?? 0) > 0 ? e.pixelWidthHeightRatio! : 1,
    };
    if (
      nextVideoSize.width !== currentVideoSize.width ||
      nextVideoSize.height !== currentVideoSize.height ||
      nextVideoSize.rotationDegrees !== currentVideoSize.rotationDegrees ||
      nextVideoSize.pixelRatio !== currentVideoSize.pixelRatio
    ) {
      currentVideoSize = nextVideoSize;
      emit('videoSizeChange', currentVideoSize);
    }
    emit('timeUpdate', { currentTime: state.positionMs / 1000 });
    if (prevPlaying !== state.isPlaying) {
      emit('playingChange', { isPlaying: state.isPlaying });
    }
    if (!prevEnded && state.ended) emit('playToEnd', {});
    if (state.durationMs > 0) emit('statusChange', { status: 'readyToPlay' });
  });

  if (uri) void btPlayer.videoOpen(uri, autoplay);
  if (uri && rate !== 1) void btPlayer.videoSetRate(rate);

  const player: TheaterVideoPlayer = {
    addListener(event, cb) {
      let set = handlers.get(event);
      if (!set) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(cb);
      return {
        remove: () => {
          set?.delete(cb);
        },
      };
    },
    play: () => {
      void btPlayer.videoPlay();
    },
    pause: () => {
      void btPlayer.videoPause();
    },
    seekBy: (deltaSec) => {
      void btPlayer.videoSeek(Math.max(0, state.positionMs + deltaSec * 1000));
    },
    replace: (nextUri) => {
      if (nextUri) void btPlayer.videoOpen(nextUri, true);
    },
    get playing() {
      return state.isPlaying;
    },
    get currentTime() {
      return state.positionMs / 1000;
    },
    set currentTime(sec: number) {
      void btPlayer.videoSeek(Math.max(0, sec * 1000));
    },
    get duration() {
      return state.durationMs > 0 ? state.durationMs / 1000 : NaN;
    },
    get playbackRate() {
      return currentRate;
    },
    set playbackRate(next: number) {
      currentRate = next;
      void btPlayer.videoSetRate(next);
    },
    get videoSize() {
      return currentVideoSize;
    },
    release() {
      if (closed) return;
      closed = true;
      sub.remove();
      void btPlayer.videoRelease();
    },
  };
  return player;
}
