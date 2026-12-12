import { btPlayer } from '../native/btPlayer';
import { createMMKV } from 'react-native-mmkv';

const mmkv = createMMKV({ id: 'bt-waveforms' });
const BARS = 120;

/**
 * Native PCM RMS analysis with an MMKV cache keyed by uri+bars so the
 * waveform scrubber only decodes each file once.
 */
export async function getWaveform(uri: string, bars = BARS): Promise<number[]> {
  const key = `wf:${bars}:${uri}`;
  try {
    const cached = mmkv.getString(key);
    if (cached) {
      const parsed = JSON.parse(cached) as number[];
      if (Array.isArray(parsed) && parsed.length === bars) return parsed;
    }
  } catch {
    /* corrupt cache — recompute */
  }

  const barsArr = await btPlayer.analyzeWaveform(uri, bars);
  const arr = Array.isArray(barsArr) ? barsArr : Array.from(barsArr as ArrayLike<number>);
  try {
    mmkv.set(key, JSON.stringify(arr));
  } catch {
    /* cache is best-effort */
  }
  return arr;
}

export function clearWaveformCache(): void {
  mmkv.clearAll();
}
