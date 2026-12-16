import type { LibraryTrack } from '../stores/libraryStore';
import { btPlayer } from '../native/btPlayer';
import type { QueueItem } from '../stores/playerStore';
import { YT_WEB_KEY } from './streamResolver';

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

function rendererText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const obj = value as Record<string, unknown>;
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((run) => rendererText((run as Record<string, unknown>).text))
      .join('');
  }
  return '';
}

function parseDurationMs(value: unknown): number {
  const text = rendererText(value);
  const parts = text.split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !Number.isFinite(part))) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0) * 1000;
}

/**
 * InnerTube's browse endpoint returns structured playlist renderers even when
 * YouTube's public HTML page is a consent/JS shell. Cookies are attached by
 * the native webPost bridge for private-but-authorized sessions.
 */
async function fetchInnerTubePlaylist(listId: string): Promise<FetchedPlaylist | null> {
  const body = JSON.stringify({
    context: {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20241202.07.00',
        hl: 'en',
        gl: 'US',
      },
    },
    browseId: `VL${listId}`,
  });
  const response = await btPlayer.webPost(
    `https://www.youtube.com/youtubei/v1/browse?key=${YT_WEB_KEY}&prettyPrint=false`,
    body
  );
  if (!response) return null;

  let root: unknown;
  try {
    root = JSON.parse(response);
  } catch {
    return null;
  }

  const entries: YtmEntry[] = [];
  const seen = new Set<string>();
  let title = '';
  let coverUrl = '';
  const add = (videoId: unknown, titleValue: unknown, artistValue: unknown, durationValue: unknown) => {
    if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || seen.has(videoId)) return;
    const songTitle = rendererText(titleValue).trim();
    if (!songTitle) return;
    seen.add(videoId);
    entries.push({
      videoId,
      title: songTitle,
      artist: rendererText(artistValue).trim() || 'Unknown Artist',
      durationMs: parseDurationMs(durationValue),
    });
  };
  const visit = (node: unknown, depth = 0): void => {
    if (depth > 40 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const playlistHeader =
      (obj.playlistHeaderRenderer as Record<string, unknown> | undefined) ??
      (obj.musicResponsiveHeaderRenderer as Record<string, unknown> | undefined) ??
      (obj.immersivePlaylistHeaderRenderer as Record<string, unknown> | undefined);
    if (playlistHeader && !title) {
      title = rendererText(playlistHeader.title ?? playlistHeader.straplineText);
    }
    const thumbnail = obj.thumbnail as Record<string, unknown> | undefined;
    const thumbnails = thumbnail?.thumbnails;
    if (!coverUrl && Array.isArray(thumbnails)) {
      const last = thumbnails[thumbnails.length - 1] as Record<string, unknown> | undefined;
      if (typeof last?.url === 'string') coverUrl = last.url;
    }

    const standardRenderer =
      (obj.playlistVideoRenderer as Record<string, unknown> | undefined) ??
      (obj.playlistPanelVideoRenderer as Record<string, unknown> | undefined);
    if (standardRenderer) {
      add(
        standardRenderer.videoId,
        standardRenderer.title,
        standardRenderer.longBylineText ?? standardRenderer.shortBylineText,
        standardRenderer.lengthText
      );
    }

    const musicRenderer = obj.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
    if (musicRenderer) {
      const itemData = musicRenderer.playlistItemData as Record<string, unknown> | undefined;
      const columns = musicRenderer.flexColumns as unknown[] | undefined;
      const firstColumn = columns?.[0] as Record<string, unknown> | undefined;
      const secondColumn = columns?.[1] as Record<string, unknown> | undefined;
      const firstRenderer = firstColumn?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown> | undefined;
      const secondRenderer = secondColumn?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown> | undefined;
      const fixedColumns = musicRenderer.fixedColumns as unknown[] | undefined;
      const durationColumn = fixedColumns?.[0] as Record<string, unknown> | undefined;
      const durationRenderer = durationColumn?.musicResponsiveListItemFixedColumnRenderer as Record<string, unknown> | undefined;
      add(
        itemData?.videoId,
        firstRenderer?.text,
        secondRenderer?.text,
        durationRenderer?.text
      );
    }
    for (const value of Object.values(obj)) visit(value, depth + 1);
  };
  visit(root);
  return entries.length > 0
    ? { title: title || `Playlist ${listId.slice(0, 8)}`, coverUrl, entries }
    : null;
}

/**
 * Module 2 — fetch a YouTube / YouTube Music playlist page: playlist title
 * from `<title>`, entries from the server-rendered `ytInitialData` blob.
 * Falls back from youtube.com to music.youtube.com (consent walls differ).
 */
export async function fetchPlaylist(listId: string): Promise<FetchedPlaylist> {
  try {
    const innerTubePlaylist = await fetchInnerTubePlaylist(listId);
    if (innerTubePlaylist) return innerTubePlaylist;
  } catch {
    /* fall back to the signed-in HTML page below */
  }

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
