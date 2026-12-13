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
  seekTo: (positionMs: number) => BtPlayerCore.seekTo(positionMs),
  next: () => BtPlayerCore.next(),
  previous: () => BtPlayerCore.previous(),
  setQueue: (items: { id: string; uri: string; title: string; artist: string; durationMs: number }[], startIndex: number, startPositionMs: number) =>
    BtPlayerCore.setQueue(JSON.stringify(items), startIndex, startPositionMs),
  setShuffle: (enabled: boolean) => BtPlayerCore.setShuffle(enabled),
  setRepeatMode: (mode: number) => BtPlayerCore.setRepeatMode(mode),
  setCrossfadeSeconds: (seconds: number) => BtPlayerCore.setCrossfadeSeconds(seconds),
  setSleepTimer: (seconds: number) => BtPlayerCore.setSleepTimer(seconds),
  clearSleepTimer: () => BtPlayerCore.clearSleepTimer(),
  setABLoop: (aMs: number, bMs: number) => BtPlayerCore.setABLoop(aMs, bMs),
  clearABLoop: () => BtPlayerCore.clearABLoop(),
  setVolume: (percent: number) => BtPlayerCore.setVolume(percent),
  getState: (): Promise<PlaybackState | Record<string, never>> => BtPlayerCore.getState(),
  getVolume: (): Promise<number> => BtPlayerCore.getVolume(),
  getAudioSessionId: (): Promise<number> => BtPlayerCore.getAudioSessionId(),
  getCurrentTrack: (): Promise<Partial<TrackInfo>> => BtPlayerCore.getCurrentTrack(),

  // — dsp —
  dspAttach: (sessionId: number) => BtPlayerCore.dspAttach(sessionId),
  dspDetach: () => BtPlayerCore.dspDetach(),
  dspSetEq: (gains: number[]) => BtPlayerCore.dspSetEq(gains),
  dspSetKnob: (name: 'subBass' | 'widener' | 'preAmp', value: number) =>
    BtPlayerCore.dspSetKnob(name, value),
  dspSetNightCinema: (enabled: boolean) => BtPlayerCore.dspSetNightCinema(enabled),
  dspSetSpeakerSafe: (active: boolean) => BtPlayerCore.dspSetSpeakerSafe(active),
  dspSetLimiter: (thresholdDb: number, attackMs: number, releaseMs: number) =>
    BtPlayerCore.dspSetLimiter(thresholdDb, attackMs, releaseMs),

  // — visualizer —
  startVisualizer: () => BtPlayerCore.startVisualizer(),
  stopVisualizer: () => BtPlayerCore.stopVisualizer(),
  isVisualizerRunning: (): boolean => BtPlayerCore.isVisualizerRunning(),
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
  webSessionInit: (): Promise<void> => BtPlayerCore.webSessionInit(),
  webSessionFlush: (): Promise<void> => BtPlayerCore.webSessionFlush(),
  webSessionClear: (service: string): Promise<void> => BtPlayerCore.webSessionClear(service),
  webSessionStatus: (): Promise<{ youtube: boolean; tiktok: boolean }> => BtPlayerCore.webSessionStatus(),
  webFetch: (url: string): Promise<string> => BtPlayerCore.webFetch(url),

  // — rolling offline pool (Module 3) —
  poolAddCandidates: (items: unknown[]): Promise<number> => BtPlayerCore.poolAddCandidates(JSON.stringify(items)),
  poolStatus: (): Promise<string> => BtPlayerCore.poolStatus(),
  poolList: (offset: number, limit: number): Promise<string> => BtPlayerCore.poolList(offset, limit),
  poolMarkWatched: (videoId: string, currentIndex: number): Promise<void> =>
    BtPlayerCore.poolMarkWatched(videoId, currentIndex),
  poolOnFeedPage: (currentIndex: number): Promise<string> => BtPlayerCore.poolOnFeedPage(currentIndex),
  poolSetPinned: (videoId: string, pinned: boolean): Promise<void> => BtPlayerCore.poolSetPinned(videoId, pinned),
  poolConfigure: (dataMode: string, targetSize: number): Promise<void> =>
    BtPlayerCore.poolConfigure(dataMode, targetSize),
  poolSaveNow: (item: unknown): Promise<string> => BtPlayerCore.poolSaveNow(JSON.stringify(item)),
  poolKickRefill: (): Promise<void> => BtPlayerCore.poolKickRefill(),
  openBatteryOptimizationSettings: () => BtPlayerCore.openBatteryOptimizationSettings(),
  openNotificationSettings: () => BtPlayerCore.openNotificationSettings(),
  openAutostartSettings: () => BtPlayerCore.openAutostartSettings(),
  openBatterySaverSettings: () => BtPlayerCore.openBatterySaverSettings(),

  // — share receiver —
  getSharedText: (): Promise<string | null> => BtPlayerCore.getSharedText(),
  clearSharedText: () => BtPlayerCore.clearSharedText(),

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
};
