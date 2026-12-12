/**
 * FFT ring buffer shared with the Skia visualizer.
 *
 * Native events (≤20 Hz) land here; the visualizer reads the latest bins from a
 * Reanimated shared value and interpolates them to 60 fps on the UI thread.
 */
import { makeMutable, type SharedValue } from 'react-native-reanimated';

export const BIN_COUNT = 64;

const initial: Float32Array = new Float32Array(BIN_COUNT);
export const fftShared: SharedValue<Float32Array> = makeMutable(initial);

let latest = initial;
const listeners = new Set<(bins: Float32Array) => void>();

export function pushFft(bins: number[]): void {
  const arr = new Float32Array(BIN_COUNT);
  const n = Math.min(bins.length, BIN_COUNT);
  for (let i = 0; i < n; i++) arr[i] = bins[i];
  latest = arr;
  fftShared.value = arr;
  listeners.forEach((l) => l(arr));
}

export function getFft(): Float32Array {
  return latest;
}

export function subscribeFft(cb: (bins: Float32Array) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Sub-bass kick detector: bin energy jump vs. rolling average. */
export function detectKick(bins: Float32Array, threshold = 1.7): boolean {
  let sum = 0;
  for (let i = 0; i < 6; i++) sum += bins[i];
  const low = sum / 6;
  return low > 40 && low > (kickAverage || 30) * threshold;
}

let kickAverage = 30;
export function updateKickAverage(bins: Float32Array): void {
  let sum = 0;
  for (let i = 0; i < 6; i++) sum += bins[i];
  const low = sum / 6;
  kickAverage = kickAverage * 0.9 + low * 0.1;
}
