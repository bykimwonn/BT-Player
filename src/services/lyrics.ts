// ─── ENGINE 3: Time-Synced Lyrics — local .lrc → LRCLIB → permanent cache ─────
// Step 1: sibling .lrc (file paths) / Step 2: lrclib.net get+search with the
// duration window / Step 3: MMKV + Android/media/<pkg>/Lyrics/<track_id>.lrc
// + beside the audio file — 100% offline once fetched.

import { createMMKV } from 'react-native-mmkv';
import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';

const mmkv = createMMKV({ id: 'bt-lyrics' });

export type LrcLine = { timeMs: number; text: string };

const TIME_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

/** Parse LRC (multi-timestamp tags, metadata lines dropped). */
export function parseLrc(text: string): LrcLine[] {
  const out: LrcLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('[ar:') || line.startsWith('[ti:') || line.startsWith('[al:') || line.startsWith('[by:')) {
      continue;
    }
    TIME_RE.lastIndex = 0;
    const stamps: number[] = [];
    let m: RegExpExecArray | null;
    while ((m = TIME_RE.exec(line)) !== null) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const frac = m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) : 0;
      stamps.push(min * 60000 + sec * 1000 + frac);
    }
    if (stamps.length === 0) continue;
    const textPart = line.replace(TIME_RE, '').trim();
    if (!textPart) continue;
    for (const t of stamps) out.push({ timeMs: t, text: textPart });
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

export type LyricsPayload = { lines: LrcLine[]; source: 'local' | 'cache' | 'lrclib' };

function siblingCandidates(uri: string): string[] {
  if (!uri) return [];
  if (uri.startsWith('file://')) {
    const path = decodeURIComponent(uri.replace('file://', ''));
    const base = path.replace(/\.[a-z0-9]+$/i, '');
    return [`${base}.lrc`, `${base}.LRC`];
  }
  return [];
}

async function fromSibling(uri: string): Promise<LrcLine[] | null> {
  const { File } = await import('expo-file-system');
  for (const path of siblingCandidates(uri)) {
    try {
      const f = new File(path);
      if (f.exists) {
        const lines = parseLrc(await f.text());
        if (lines.length > 0) return lines;
      }
    } catch {
      /* not readable — fall through */
    }
  }
  return null;
}

type LrclibGet = {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
};

async function lrclibGet(
  title: string,
  artist: string,
  durationSec: number
): Promise<string | null> {
  const clean = (s: string) => s.replace(/[([{].*?[)\]}]/g, '').replace(/["'`]/g, '').trim();
  const t = clean(title);
  const a = clean(artist);
  try {
    const params = new URLSearchParams({ track_name: t, artist_name: a });
    if (durationSec > 0) params.set('duration', String(Math.round(durationSec)));
    const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`);
    if (res.ok) {
      const data = (await res.json()) as LrclibGet;
      if (data.syncedLyrics) return data.syncedLyrics;
    }
  } catch {
    /* search fallback below */
  }
  try {
    const res = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${t} ${a}`.trim())}`
    );
    if (res.ok) {
      const list = (await res.json()) as LrclibGet[];
      const withSync = list.find((r) => r.syncedLyrics);
      if (withSync?.syncedLyrics) return withSync.syncedLyrics;
    }
  } catch {
    /* offline */
  }
  return null;
}

/**
 * Resolve synced lyrics: memory/disk cache → sibling .lrc → LRCLIB. Persists
 * every successful fetch to Android/media/<pkg>/Lyrics/<id>.lrc (native) and
 * beside the audio file (MediaStore) so it survives reinstall-free offline use.
 */
export async function getLyrics(opts: {
  id: string;
  uri: string;
  title: string;
  artist: string;
  durationMs: number;
}): Promise<LyricsPayload | null> {
  const key = opts.id || `${opts.title}|${opts.artist}`;
  if (!key) return null;

  // 0) MMKV cache
  try {
    const cached = mmkv.getString(key);
    if (cached) {
      const lines = parseLrc(cached);
      if (lines.length > 0) return { lines, source: 'cache' };
    }
  } catch {
    /* continue */
  }

  // 1) permanent native cache (Android/media/<pkg>/Lyrics/<id>.lrc)
  try {
    const disk = await btPlayer.readAppFile(`${key}.lrc`);
    if (disk && disk.length > 0) {
      const lines = parseLrc(disk);
      if (lines.length > 0) {
        mmkv.set(key, disk);
        return { lines, source: 'cache' };
      }
    }
  } catch {
    /* continue */
  }

  // 2) sibling .lrc next to the audio file (file:// URIs)
  const local = await fromSibling(opts.uri);
  if (local) {
    try {
      mmkv.set(key, '');
    } catch {
      /* noop */
    }
    return { lines: local, source: 'local' };
  }

  // 3) LRCLIB
  const text = await lrclibGet(opts.title, opts.artist, opts.durationMs / 1000);
  if (!text) return null;
  const lines = parseLrc(text);
  if (lines.length === 0) return null;

  try {
    mmkv.set(key, text);
    void btPlayer.saveAppFile(`${key}.lrc`, text).catch(() => {});
    if (opts.uri && !opts.uri.startsWith('http')) {
      const base = (opts.title || key).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
      void btPlayer.saveSidecarFile(opts.uri, `${base}.lrc`, text).catch(() => {});
    }
  } catch {
    /* cache best-effort */
  }

  return { lines, source: 'lrclib' };
}

/** Index of the line that should glow at `positionMs` (-1 before first). */
export function activeLineIndex(lines: LrcLine[], positionMs: number): number {
  if (lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Persist a user-provided LRC for a track (future loads hit cache). */
export function rememberLyrics(key: string, text: string): void {
  try {
    mmkv.set(key, text);
  } catch {
    /* noop */
  }
  void btPlayer.saveAppFile(`${key}.lrc`, text).catch(() => {});
}

/** Whether lyrics were ever cached for this track (for the pill state). */
export function hasCachedLyrics(key: string): boolean {
  try {
    return !!mmkv.getString(key);
  } catch {
    return false;
  }
}

export function lyricsCacheKey(id: string): string {
  return id || 'unknown';
}

export function defaultTargetLang(): string {
  return useSettings.getState().subtitleTargetLang || 'en';
}
