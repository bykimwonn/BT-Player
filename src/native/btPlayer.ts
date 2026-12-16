import { EventEmitter, type EventSubscription } from 'expo-modules-core';
import BtPlayerCore from '../../modules/bt-player-core/src/index';

export type PlaybackState = {
  playing: boolean;
  positionMs: number;
  durationMs: number;
  index: number;
  queueSize: number;
  hasNext: boolean;
  hasPrev: boolean;
  shuffle: boolean;
  repeatMode: number; // 0 off, 1 all, 2 one
  crossfadeMs: number;
  sleepRemainingMs: number;
  abLoopA: number;
  abLoopB: number;
};

export type TrackInfo = {
  id: string;
  uri: string;
  title: string;
  artist: string;
  durationMs: number;
  index: number;
};

export type OutputDevice = {
  name: string;
  isBuiltinSpeaker: boolean;
  isBluetooth: boolean;
  musungo: boolean;
};

export type AntiKillStatus = {
  batteryOptimizationIgnored: boolean;
  notificationsEnabled: boolean;
  autostartStatus: 'granted' | 'denied' | 'unknown';
  isXiaomi: boolean;
};

type BtEvents = Record<string, (...args: any[]) => void>;
const emitter = new EventEmitter<BtEvents>(BtPlayerCore as never);

/** Typed wrappers over the native core. All playback calls are fire-and-forget. */
export const btPlayer = {
  // — playback —
  play: () => BtPlayerCore.play(),
  pause: () => BtPlayerCore.pause(),
  togglePlay: () => BtPlayerCore.togglePlay(),
  seekTo: (positionMs: number) => BtPlayerCore.seekTo(Number(positionMs) || 0),
  next: () => BtPlayerCore.next(),
  previous: () => BtPlayerCore.previous(),
  setQueue: (items: { id: string; uri: string; title: string; artist: string; durationMs: number }[], startIndex: number, startPositionMs: number) =>
    BtPlayerCore.setQueue(JSON.stringify(items), Number(startIndex) || 0, Number(startPositionMs) || 0),
  removeQueueItem: (index: number) => BtPlayerCore.removeQueueItem(Number(index) || 0),
  setShuffle: (enabled: boolean) => BtPlayerCore.setShuffle(enabled),
  setRepeatMode: (mode: number) => BtPlayerCore.setRepeatMode(mode),
  setCrossfadeSeconds: (seconds: number) => BtPlayerCore.setCrossfadeSeconds(Number(seconds) || 0),
  setSleepTimer: (seconds: number) => BtPlayerCore.setSleepTimer(Number(seconds) || 0),
  clearSleepTimer: () => BtPlayerCore.clearSleepTimer(),
  setABLoop: (aMs: number, bMs: number) => BtPlayerCore.setABLoop(Number(aMs) || 0, Number(bMs) || 0),
  clearABLoop: () => BtPlayerCore.clearABLoop(),
  setVolume: (percent: number) => BtPlayerCore.setVolume(Number(percent) || 0),
  getState: (): Promise<PlaybackState | Record<string, never>> => BtPlayerCore.getState(),
  getVolume: (): Promise<number> => BtPlayerCore.getVolume(),
  getAudioSessionId: (): Promise<number> => BtPlayerCore.getAudioSessionId(),
  getCurrentTrack: (): Promise<Partial<TrackInfo>> => BtPlayerCore.getCurrentTrack(),

  // — dsp —
  dspAttach: (sessionId: number) => BtPlayerCore.dspAttach(sessionId),
  dspDetach: () => BtPlayerCore.dspDetach(),
  dspSetEq: (gains: number[]) =>
    BtPlayerCore.dspSetEq(gains.map((g) => {
      const v = Number(g);
      return Number.isFinite(v) ? v : 0;
    })),
  dspSetKnob: (name: 'subBass' | 'widener' | 'preAmp', raw: number): void => {
    const value = Number(raw);
    BtPlayerCore.dspSetKnob(name, Number.isFinite(value) ? value : 0);
  },
  dspSetAutoLevelDb: (db: number) => BtPlayerCore.dspSetAutoLevelDb(db),
  dspSetNightCinema: (enabled: boolean) => BtPlayerCore.dspSetNightCinema(enabled),
  dspSetSpeakerSafe: (active: boolean) => BtPlayerCore.dspSetSpeakerSafe(active),
  dspSetLimiter: (thresholdDb: number, attackMs: number, releaseMs: number) =>
    BtPlayerCore.dspSetLimiter(thresholdDb, attackMs, releaseMs),

  // — visualizer —
  startVisualizer: () => BtPlayerCore.startVisualizer(),
  stopVisualizer: () => BtPlayerCore.stopVisualizer(),
  isVisualizerRunning: (): boolean => BtPlayerCore.isVisualizerRunning(),
  /** Re-load the JS bundle (theme switch re-captures all styles). Sync native fn. */
  reloadApp: () => BtPlayerCore.reloadApp(),
  requestRecordAudioPermission: (): Promise<{ granted: boolean }> =>
    BtPlayerCore.requestRecordAudioPermission(),

  // — waveform —
  analyzeWaveform: (uri: string, bars: number): Promise<number[]> =>
    BtPlayerCore.analyzeWaveform(uri, bars),

  // — devices / anti-kill —
  getOutputDevice: (): Promise<OutputDevice> => BtPlayerCore.getOutputDevice(),
  getAntiKillStatus: (): Promise<AntiKillStatus> => BtPlayerCore.getAntiKillStatus(),
  // — library helpers (§3) —
  getAssetFolders: (ids: string[]): Promise<Record<string, string>> => BtPlayerCore.getAssetFolders(ids),
  getAlbumArt: (uri: string): Promise<string | null> => BtPlayerCore.getAlbumArt(uri),

  // — connected accounts (Module 1) —
  // Native side is a SYNC Function (returns null) — must be adapted to a
  // real Promise or `.catch` on the result crashes the app (null.catch).
  webSessionInit: async (): Promise<void> => {
    BtPlayerCore.webSessionInit();
  },
  webSessionFlush: async (): Promise<void> => {
    BtPlayerCore.webSessionFlush();
  },
  webSessionClear: async (service: string): Promise<void> => {
    BtPlayerCore.webSessionClear(service);
  },
  webSessionStatus: (): Promise<{ youtube: boolean; tiktok: boolean }> => BtPlayerCore.webSessionStatus(),
  webFetch: (url: string): Promise<string> => BtPlayerCore.webFetch(url),
  webPost: (url: string, body: string): Promise<string> => BtPlayerCore.webPost(url, body),
  editTrackMediaMeta: (id: string, title: string, artist: string): Promise<boolean> =>
    BtPlayerCore.editTrackMediaMeta(id, title, artist),
  setRingtone: (uri: string): Promise<string> => BtPlayerCore.setRingtone(uri),

  // — rolling offline pool (Module 3) —
  poolAddCandidates: (items: unknown[]): Promise<number> => BtPlayerCore.poolAddCandidates(JSON.stringify(items)),
  poolStatus: (): Promise<string> => BtPlayerCore.poolStatus(),
  videoThumb: (uri: string): Promise<string> => BtPlayerCore.videoThumb(uri),
  telemetryJson: (): Promise<string> => BtPlayerCore.telemetryJson(),
  deleteMedia: (uri: string): Promise<boolean> => BtPlayerCore.deleteMedia(uri),
  poolList: (offset: number, limit: number): Promise<string> => BtPlayerCore.poolList(offset, limit),
  poolMarkWatched: (videoId: string, currentIndex: number): Promise<void> =>
    BtPlayerCore.poolMarkWatched(videoId, currentIndex),
  poolOnFeedPage: (currentIndex: number): Promise<string> => BtPlayerCore.poolOnFeedPage(currentIndex),
  poolSetPinned: (videoId: string, pinned: boolean): Promise<void> => BtPlayerCore.poolSetPinned(videoId, pinned),
  poolConfigure: (dataMode: string, targetSize: number): Promise<void> =>
    BtPlayerCore.poolConfigure(dataMode, targetSize),
  poolSaveNow: (item: unknown): Promise<string> => BtPlayerCore.poolSaveNow(JSON.stringify(item)),
  poolKickRefill: (): Promise<void> => BtPlayerCore.poolKickRefill(),
  poolNote: (json: string): Promise<void> => BtPlayerCore.poolNote(json),
  poolRemove: (videoId: string): Promise<boolean> => BtPlayerCore.poolRemove(videoId),

  // — Engine 2: universal FFmpeg video engine —
  videoOpen: (uri: string, autoplay: boolean): Promise<void> => BtPlayerCore.videoOpen(uri, autoplay),
  videoPlay: (): Promise<void> => BtPlayerCore.videoPlay(),
  videoPause: (): Promise<void> => BtPlayerCore.videoPause(),
  videoSeek: (ms: number): Promise<void> => BtPlayerCore.videoSeek(Number(ms) || 0),
  videoStop: (): Promise<void> => BtPlayerCore.videoStop(),
  videoRelease: (): Promise<void> => BtPlayerCore.videoRelease(),
  videoState: async (): Promise<{ positionMs: number; durationMs: number; isPlaying: boolean; ended: boolean }> =>
    JSON.parse(await BtPlayerCore.videoState()) as {
      positionMs: number;
      durationMs: number;
      isPlaying: boolean;
      ended: boolean;
    },
  videoTracks: async (): Promise<
    Array<{
      groupIndex: number;
      type: 'AUDIO' | 'TEXT' | 'VIDEO' | 'OTHER';
      name: string;
      selected: boolean;
      tracks: Array<{ trackIndex: number; label: string; selected?: boolean }>;
    }>
  > => JSON.parse(await BtPlayerCore.videoTracks()),
  videoSelectAudio: (groupIndex: number, trackIndex: number): Promise<void> =>
    BtPlayerCore.videoSelectAudio(groupIndex, trackIndex),

  videoSetRate: (rate: number): Promise<void> => BtPlayerCore.videoSetRate(Number(rate) || 1),
  videoSetVolume: (percent: number): Promise<void> => BtPlayerCore.videoSetVolume(Number(percent) || 0),
  videoGetVolume: (): Promise<number> => BtPlayerCore.videoGetVolume(),

  // — Engine 1: telemetry + daily auto-favorites —
  trackRecord: (trackId: string, positionMs: number, durationMs: number): Promise<void> =>
    BtPlayerCore.trackRecord(trackId, positionMs, durationMs),
  dailyFavorites: async (limit: number): Promise<
    Array<{
      trackId: string;
      playCount: number;
      finishes: number;
      completionRate: number;
      lastPlayed: number;
      bucket: string;
      score: number;
    }>
  > => JSON.parse(await BtPlayerCore.dailyFavorites(limit)),

  // — Engine 3/4: sidecar writes beside the original file —
  saveSidecarFile: (parentUri: string, fileName: string, text: string): Promise<string> =>
    BtPlayerCore.saveSidecarFile(parentUri, fileName, text),

  // — Engine 3: permanent offline lyrics cache —
  saveAppFile: (fileName: string, text: string): Promise<string> =>
    BtPlayerCore.saveAppFile(fileName, text),
  readAppFile: (fileName: string): Promise<string> => BtPlayerCore.readAppFile(fileName),

  // — Engine 5: OpenSubtitles hash + ambient identify capture —
  osdbHash: (uri: string): Promise<string> => BtPlayerCore.osdbHash(uri),
  identifyCaptureMic: (seconds: number): Promise<string> =>
    BtPlayerCore.identifyCaptureMic(seconds),

  // — Engine 4: ML Kit on-device translation + live voice captions —
  translatePrepare: (source: string, target: string): Promise<string> =>
    BtPlayerCore.translatePrepare(source, target),
  translateText: (text: string, source: string, target: string): Promise<string> =>
    BtPlayerCore.translateText(text, source, target),
  translateDetect: (text: string): Promise<string> => BtPlayerCore.translateDetect(text),
  liveTranslateStart: (source: string): Promise<string> =>
    BtPlayerCore.liveTranslateStart(source),
  liveTranslateStop: (): Promise<void> => BtPlayerCore.liveTranslateStop(),

  // — Engine 6: floating mini-window —
  setPiPContext: (active: boolean, w: number, h: number): Promise<void> =>
    BtPlayerCore.setPiPContext(active, w, h),
  enterPip: (): Promise<string> => BtPlayerCore.enterPip(),
  openBatteryOptimizationSettings: () => BtPlayerCore.openBatteryOptimizationSettings(),
  openNotificationSettings: () => BtPlayerCore.openNotificationSettings(),
  openAutostartSettings: () => BtPlayerCore.openAutostartSettings(),
  openBatterySaverSettings: () => BtPlayerCore.openBatterySaverSettings(),

  // — share receiver —
  getSharedText: (): Promise<string | null> => BtPlayerCore.getSharedText(),
  clearSharedText: (): void => {
    BtPlayerCore.clearSharedText();
  },

  // — events —
  onPlaybackState: (cb: (state: PlaybackState) => void): EventSubscription =>
    emitter.addListener('onPlaybackState', cb),
  onTrackChanged: (cb: (track: TrackInfo) => void): EventSubscription =>
    emitter.addListener('onTrackChanged', cb),
  onMediaError: (cb: (e: { message: string }) => void): EventSubscription =>
    emitter.addListener('onMediaError', cb),
  onSleepTimerExpired: (cb: () => void): EventSubscription =>
    emitter.addListener('onSleepTimerExpired', cb),
  onAudioSessionReady: (cb: (e: { sessionId: number }) => void): EventSubscription =>
    emitter.addListener('onAudioSessionReady', cb),
  onFft: (cb: (e: { bins: number[] }) => void): EventSubscription =>
    emitter.addListener('onFft', cb),
  onVisualizerError: (cb: (e: { message: string }) => void): EventSubscription =>
    emitter.addListener('onVisualizerError', cb),
  onMusungoDevice: (cb: (e: { name: string }) => void): EventSubscription =>
    emitter.addListener('onMusungoDevice', cb),
  onOutputDeviceChanged: (cb: (e: { name: string; isBuiltinSpeaker: boolean; isBluetooth: boolean }) => void): EventSubscription =>
    emitter.addListener('onOutputDeviceChanged', cb),  onPoolNeedsRefill: (cb: () => void): EventSubscription =>
    emitter.addListener('onPoolNeedsRefill', cb),
  onShareText: (cb: (e: { text: string }) => void): EventSubscription =>
    emitter.addListener('onShareText', cb),
  onVideoState: (
    cb: (e: {
      type: 'state' | 'error';
      positionMs?: number;
      durationMs?: number;
      isPlaying?: boolean;
      ended?: boolean;
      message?: string;
      code?: string;
    }) => void
  ): EventSubscription => emitter.addListener('onVideoState', cb),
  onPipAction: (
    cb: (e: { action: 'rewind' | 'toggle' | 'next' }) => void
  ): EventSubscription => emitter.addListener('onPipAction', cb),
  onLiveCaption: (
    cb: (e: {
      type: 'caption' | 'unavailable' | 'error';
      original?: string;
      translated?: string;
      message?: string;
    }) => void
  ): EventSubscription => emitter.addListener('onLiveCaption', cb),
};
