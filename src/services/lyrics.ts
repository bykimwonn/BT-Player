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

export type LyricsPayload = {
  lines: LrcLine[];
  source: 'local' | 'cache' | 'lrclib';
  /** Plain lyric text is shown without pretending its lines are time-synced. */
  synced: boolean;
};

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

type LrclibItem = {
  trackName?: string;
  artistName?: string;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
};
type LrclibLyrics = { text: string; synced: boolean };

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function lyricCandidate(item: LrclibItem): LrclibLyrics | null {
  if (item.syncedLyrics?.trim()) return { text: item.syncedLyrics, synced: true };
  if (item.plainLyrics?.trim()) return { text: item.plainLyrics, synced: false };
  return null;
}

async function lrclibGet(
  title: string,
  artist: string,
  durationSec: number
): Promise<LrclibLyrics | null> {
  const clean = (s: string) => s.replace(/[([{].*?[)\]}]/g, '').replace(/["'`]/g, '').trim();
  const t = clean(title);
  const a = clean(artist);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const params = new URLSearchParams({ track_name: t, artist_name: a });
    if (durationSec > 0) params.set('duration', String(Math.round(durationSec)));
    const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
      signal: controller.signal,
    });
    if (res.ok) {
      const result = lyricCandidate((await res.json()) as LrclibItem);
      if (result) return result;
    }
  } catch {
    /* search fallback below */
  } finally {
    clearTimeout(timeout);
  }

  const searchController = new AbortController();
  const searchTimeout = setTimeout(() => searchController.abort(), 9000);
  try {
    const res = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${t} ${a}`.trim())}`,
      { signal: searchController.signal }
    );
    if (!res.ok) return null;
    const list = (await res.json()) as LrclibItem[];
    const candidates = list
      .map((item) => ({ item, lyrics: lyricCandidate(item) }))
      .filter((entry): entry is { item: LrclibItem; lyrics: LrclibLyrics } => entry.lyrics !== null);
    candidates.sort((left, right) => {
      const score = (entry: (typeof candidates)[number]) =>
        (normalizeName(entry.item.trackName ?? '') === normalizeName(t) ? 4 : 0) +
        (normalizeName(entry.item.artistName ?? '') === normalizeName(a) ? 2 : 0) +
        (entry.lyrics.synced ? 1 : 0);
      return score(right) - score(left);
    });
    return candidates[0]?.lyrics ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(searchTimeout);
  }
}

function plainLyricLines(text: string): LrcLine[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => ({ timeMs: index, text: line }));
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

  // 0) MMKV cache. Synced LRC wins; plain text is a useful no-key fallback.
  try {
    const cached = mmkv.getString(key);
    if (cached) {
      const lines = parseLrc(cached);
      if (lines.length > 0) return { lines, source: 'cache', synced: true };
    }
    const plain = mmkv.getString(`plain:${key}`);
    if (plain) {
      const lines = plainLyricLines(plain);
      if (lines.length > 0) return { lines, source: 'cache', synced: false };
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
        return { lines, source: 'cache', synced: true };
      }
    }
  } catch {
    /* continue */
  }

  // 2) sibling .lrc next to the audio file (file:// URIs)
  const local = await fromSibling(opts.uri);
  if (local) return { lines: local, source: 'local', synced: true };

  // 3) LRCLIB works without an app token. Prefer time-synced LRC, but keep
  // plain text as a useful fallback instead of returning an empty result.
  const lyrics = await lrclibGet(opts.title, opts.artist, opts.durationMs / 1000);
  if (!lyrics) return null;
  const lines = lyrics.synced ? parseLrc(lyrics.text) : plainLyricLines(lyrics.text);
  if (lines.length === 0) return null;

  try {
    if (lyrics.synced) {
      mmkv.set(key, lyrics.text);
      void btPlayer.saveAppFile(`${key}.lrc`, lyrics.text).catch(() => {});
      if (opts.uri && !opts.uri.startsWith('http')) {
        const base = (opts.title || key).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
        void btPlayer.saveSidecarFile(opts.uri, `${base}.lrc`, lyrics.text).catch(() => {});
      }
    } else {
      mmkv.set(`plain:${key}`, lyrics.text);
    }
  } catch {
    /* cache best-effort */
  }

  return { lines, source: 'lrclib', synced: lyrics.synced };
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
