import type { LibraryTrack } from '../stores/libraryStore';
import { btPlayer } from '../native/btPlayer';
import type { QueueItem } from '../stores/playerStore';

export type YtmEntry = {
  videoId: string;
  title: string;
  artist: string;
  durationMs: number;
};

export type HybridQueueResult = {
  queue: QueueItem[];
  local: number;
  online: number;
  missing: number;
};

export type FetchedPlaylist = { title: string; coverUrl: string; entries: YtmEntry[] };

/**
 * Module 2 — fetch a YouTube / YouTube Music playlist page: playlist title
 * from `<title>`, entries from the server-rendered `ytInitialData` blob.
 * Falls back from youtube.com to music.youtube.com (consent walls differ).
 */
export async function fetchPlaylist(listId: string): Promise<FetchedPlaylist> {
  const hosts = ['https://www.youtube.com', 'https://music.youtube.com'];
  for (const host of hosts) {
    try {
      // Cookie-attached native GET — syncs as the signed-in YTM user when a
      // session exists, falls back to a plain anonymous page otherwise.
      const html = await btPlayer.webFetch(`${host}/playlist?list=${encodeURIComponent(listId)}`);
      if (!html) continue;
      const rawTitle = html.match(/<title>([^<]+)<\/title>/)?.[1] ?? '';
      const title = rawTitle
        .replace(/\s*[-|]\s*YouTube Music\s*$/i, '')
        .replace(/\s*[-|]\s*YouTube\s*$/i, '')
        .trim();
      const out: YtmEntry[] = [];
      const chunks = html.split('"playlistVideoRenderer"');
      for (let i = 1; i < chunks.length && out.length < 200; i++) {
        const chunk = chunks[i].slice(0, 2500);
        const id = chunk.match(/"videoId":"([\w-]{6,})"/)?.[1];
        const t = chunk.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1];
        const artist =
          chunk.match(/"longBylineText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          chunk.match(/"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          'Unknown Artist';
        if (id && t) {
          out.push({
            videoId: id,
            title: t.replace(/\\u0026/g, '&').replace(/\\"/g, '"'),
            artist: artist.replace(/\\u0026/g, '&'),
            durationMs: 0,
          });
        }
      }
      const coverUrl =
        html.match(/"thumbnail":\{"thumbnails":\[\{"url":"(https:\/\/[^"]+)"/)?.[1] ?? '';
      if (out.length > 0) {
        return { title: title || `Playlist ${listId.slice(0, 8)}`, coverUrl, entries: out };
      }
    } catch {
      /* try next host */
    }
  }
  return { title: '', coverUrl: '', entries: [] };
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/\([^)]*(mp3|kbps|\d{2,4}\s?k)[^)]*\)/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export async function buildHybridQueue(
  entries: YtmEntry[],
  tracks: LibraryTrack[],
  resolverBase: string
): Promise<HybridQueueResult> {
  const localByTitle = new Map<string, LibraryTrack>();
  for (const t of tracks) {
    const key = normalize(t.title);
    if (key && !localByTitle.has(key)) localByTitle.set(key, t);
  }

  const resolver = resolverBase.trim().replace(/\/$/, '');
  const queue: QueueItem[] = [];
  let local = 0;
  let online = 0;
  let missing = 0;

  for (const e of entries.slice(0, 100)) {
    const key = normalize(e.title);
    const match = key ? localByTitle.get(key) : undefined;
    if (match) {
      queue.push({
        id: match.id,
        uri: match.uri,
        title: match.title,
        artist: match.artist,
        durationMs: match.durationMs,
      });
      local++;
      continue;
    }
    if (resolver) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const res = await fetch(`${resolver}/stream?videoId=${encodeURIComponent(e.videoId)}`, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = (await res.json()) as { url?: string };
          if (data.url) {
            queue.push({ id: e.videoId, uri: data.url, title: e.title, artist: e.artist, durationMs: e.durationMs });
            online++;
            continue;
          }
        }
      } catch {
        /* resolver offline — counts as missing */
      }
    }
    missing++;
  }

  if (queue.length === 0 && entries.length > 0) {
    throw new Error('NO MATCHES — SET A STREAM RESOLVER IN SETTINGS');
  }
  return { queue, local, online, missing };
}

export function parsePlaylistId(url: string): string | null {
  return url.match(/[?&]list=([\w-]{6,})/)?.[1] ?? null;
}
