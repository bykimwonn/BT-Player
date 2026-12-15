import { DEFAULT_EQ, type SettingsState, type EQPresetId } from '../stores/settingsStore';

export type AudioOutputKind = 'speaker' | 'bluetooth' | 'wired';

const VOLUME_MIN = 0;
const VOLUME_MAX = 150;
const NORMALIZER_FLOOR = 0.58;
const NORMALIZER_TARGET = 0.24;
const EQ_DELTA_LIMIT_DB = 1.5;
const EQ_BAND_CENTERS_HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

/**
 * App-level volume policy. This limits volume changes made through BT Player;
 * Android hardware keys and headphone firmware can still change output level.
 * Percent is not SPL and is deliberately never described as a dB guarantee.
 */
export function effectiveVolumePercent(
  requested: number,
  enabled: boolean,
  ceilingPercent: number
): number {
  const value = Math.max(VOLUME_MIN, Math.min(VOLUME_MAX, Number(requested) || 0));
  if (!enabled) return value;
  const ceiling = Math.max(40, Math.min(100, Number(ceilingPercent) || 70));
  return Math.min(value, ceiling);
}

/** RMS proxy of the visualizer's 64 post-DSP logarithmic output bins (0–1). */
export function measureOutputLevel(bins: readonly number[]): number {
  if (bins.length < 8) return 0;
  // Ignore the first two subsonic bins and the last noisy edge bins.
  const useful = bins.slice(2, Math.min(61, bins.length));
  if (useful.length === 0) return 0;
  const power = useful.reduce((sum, value) => {
    const x = Math.max(0, Math.min(255, Number(value) || 0)) / 255;
    return sum + x * x;
  }, 0);
  return Math.sqrt(power / useful.length);
}

/**
 * Conservative loudness compensation: only attenuates tracks above the target
 * level, never boosts a quiet track. Returns a software player gain in [0.58,1].
 */
export function computeLoudnessAttenuation(level: number, target = NORMALIZER_TARGET): number {
  if (!Number.isFinite(level) || level <= 0) return 1;
  const ratio = target / level;
  return Math.max(NORMALIZER_FLOOR, Math.min(1, ratio));
}

type LevelWindow = {
  trackId: string;
  startedAt: number;
  lastSampleAt: number;
  samples: number[];
  settledGain: number | null;
};

let levelWindow: LevelWindow | null = null;
let dynamicEqDb = Array<number>(10).fill(0);
let lastEqUpdateAt = 0;
let lastEqPushAt = 0;

export function resetTrackAudioAnalysis(trackId: string): void {
  levelWindow = {
    trackId,
    startedAt: Date.now(),
    lastSampleAt: 0,
    samples: [],
    settledGain: null,
  };
  dynamicEqDb = Array<number>(10).fill(0);
  lastEqUpdateAt = 0;
  lastEqPushAt = 0;
}

/** Call from FFT events. Returns one settled level correction per track. */
export function sampleTrackGain(
  trackId: string,
  bins: readonly number[],
  now = Date.now()
): number | null {
  if (!trackId) return null;
  if (!levelWindow || levelWindow.trackId !== trackId) resetTrackAudioAnalysis(trackId);
  const window = levelWindow;
  if (!window) return null;
  if (window.settledGain != null) return null;
  if (now - window.lastSampleAt < 250) return null;
  window.lastSampleAt = now;
  const level = measureOutputLevel(bins);
  if (level > 0.005) window.samples.push(level);

  // Let the track establish its average, then apply once; this avoids chasing
  // every kick or vocal phrase and keeps playback gain stable within a song.
  if (now - window.startedAt < 5000 || window.samples.length < 8) return null;
  const sorted = [...window.samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  window.settledGain = computeLoudnessAttenuation(median);
  return window.settledGain;
}

function nearestBin(freq: number, count: number): number {
  if (count <= 1) return 0;
  const fraction = Math.log(freq / 20) / Math.log(20_000 / 20);
  return Math.max(0, Math.min(count - 1, Math.round(fraction * (count - 1))));
}

/**
 * Slow, small live tonal correction (at most ±1.5 dB per band). It balances
 * the spectrum around its own median and smooths changes to avoid EQ pumping.
 */
export function sampleAdaptiveEq(bins: readonly number[], strengthPercent: number, now = Date.now()): number[] | null {
  if (bins.length < 16 || now - lastEqUpdateAt < 1200) return null;
  lastEqUpdateAt = now;
  const levels = EQ_BAND_CENTERS_HZ.map((freq) => {
    const i = nearestBin(freq, bins.length);
    const left = Math.max(0, i - 1);
    const right = Math.min(bins.length - 1, i + 1);
    const local = bins.slice(left, right + 1).map((v) => Math.max(0, Number(v) || 0));
    return local.reduce((sum, v) => sum + v, 0) / local.length;
  });
  const positive = levels.filter((x) => x > 0);
  if (positive.length < 6) return null;
  const sorted = [...positive].sort((a, b) => a - b);
  const target = sorted[Math.floor(sorted.length / 2)];
  const strength = Math.max(0, Math.min(100, strengthPercent)) / 100;
  const alpha = 0.12;
  dynamicEqDb = levels.map((level, i) => {
    const relativeDb = 20 * Math.log10((level + 4) / (target + 4));
    const desired = Math.max(-EQ_DELTA_LIMIT_DB, Math.min(EQ_DELTA_LIMIT_DB, -relativeDb * strength * 0.18));
    return dynamicEqDb[i] + (desired - dynamicEqDb[i]) * alpha;
  });
  if (now - lastEqPushAt < 900) return null;
  lastEqPushAt = now;
  return [...dynamicEqDb];
}

const OUTPUT_EQ_DELTAS: Record<AudioOutputKind, number[]> = {
  // Complement the speaker-safe shelf gently; avoid adding sub-bass to the phone speaker.
  speaker: [0, -0.5, -0.35, 0, 0.1, 0.25, 0.25, 0.1, 0, 0],
  // Small correction only; the connected headset's own response is unknown.
  bluetooth: [0.35, 0.3, 0.15, 0, 0, 0.1, 0.1, 0, 0, 0],
  wired: Array<number>(10).fill(0),
};

export function effectiveEqGains(
  settings: SettingsState,
  outputKind: AudioOutputKind,
  liveDeltaDb: readonly number[] = dynamicEqDb
): number[] {
  const preset = settings.activePreset as EQPresetId;
  const base = preset === 'custom' ? settings.customEq : DEFAULT_EQ[preset] ?? DEFAULT_EQ.flat;
  const deviceDelta = settings.adaptiveSound ? OUTPUT_EQ_DELTAS[outputKind] : Array<number>(10).fill(0);
  const dynamic = settings.autoEqEnabled ? liveDeltaDb : Array<number>(10).fill(0);
  return Array.from({ length: 10 }, (_, i) => {
    const value = (base[i] ?? 0) + (deviceDelta[i] ?? 0) + (dynamic[i] ?? 0);
    return Math.max(-12, Math.min(12, value));
  });
}

export function resetAdaptiveEq(): void {
  dynamicEqDb = Array<number>(10).fill(0);
  lastEqUpdateAt = 0;
  lastEqPushAt = 0;
}
