import type { FeedItem } from '../stores/feedStore';
import { useFeed } from '../stores/feedStore';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';

type ResolverResponse = {
  items?: {
    id: string;
    url: string;
    title?: string;
    creator?: string;
    topic?: string;
    durationMs?: number;
    poster?: string;
  }[];
};

/**
 * Configurable stream resolver. When a base URL is set in Settings the feed
 * asks it for the topic's stream; otherwise (or on failure) the WebView /
 * YouTube-embed fallback route is used — signalled via `resolverOk=false`.
 */
const searchCache = new Map<string, { at: number; items: FeedItem[] }>();
const SEARCH_TTL_MS = 90_000;
const YT_WEB_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';

function decodeText(s: string): string {
  return s.replace(/\\u0026/g, '&').replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
}

function durMs(s: string): number {
  const parts = s.split(':').map((p) => Number(p));
  if (parts.length === 0 || parts.some((n) => Number.isNaN(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0) * 1000;
}

function rendererText(value: unknown): string {
  if (typeof value === 'string') return decodeText(value);
  if (!value || typeof value !== 'object') return '';
  const obj = value as Record<string, unknown>;
  if (typeof obj.simpleText === 'string') return decodeText(obj.simpleText);
  if (typeof obj.content === 'string') return decodeText(obj.content);
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((run) => rendererText((run as Record<string, unknown>).text))
      .join('');
  }
  return '';
}

/** Parse YouTube's nested InnerTube search JSON without depending on renderer paths. */
async function fetchInnerTubeSearch(q: string, topic: string): Promise<FeedItem[]> {
  const body = JSON.stringify({
    context: {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20241202.07.00',
        hl: 'en',
        gl: 'US',
      },
    },
    query: q,
  });
  const response = await btPlayer.webPost(
    `https://www.youtube.com/youtubei/v1/search?key=${YT_WEB_KEY}&prettyPrint=false`,
    body
  );
  if (!response) return [];
  let root: unknown;
  try {
    root = JSON.parse(response);
  } catch {
    return [];
  }

  const items: FeedItem[] = [];
  const seen = new Set<string>();
  const visit = (node: unknown, depth = 0): void => {
    if (depth > 30 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const id = typeof obj.videoId === 'string' ? obj.videoId : '';
    if (/^[\w-]{11}$/.test(id) && !seen.has(id)) {
      const title = rendererText(obj.title ?? obj.headline) || id;
      const creator = rendererText(obj.ownerText ?? obj.shortBylineText ?? obj.longBylineText) || 'Unknown';
      const length = rendererText(obj.lengthText);
      const thumbnailContainer = obj.thumbnail as Record<string, unknown> | undefined;
      const thumbs = (thumbnailContainer?.thumbnails ?? []) as Record<string, unknown>[];
      const thumb = thumbs.length > 0 ? String(thumbs[thumbs.length - 1].url ?? '') : '';
      seen.add(id);
      items.push({
        id,
        uri: `https://www.youtube.com/watch?v=${id}`,
        title,
        creator,
        topic,
        durationMs: length ? durMs(length) : 0,
        posterUri: thumb || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      });
    }
    for (const value of Object.values(obj)) visit(value, depth + 1);
  };
  visit(root);
  return items.slice(0, 30);
}

/**
 * Out-of-the-box feed source: server-rendered YouTube search parsed on-device
 * through the native webFetch (no CORS; shares the WebView cookie jar). This
 * is what makes the feed work with NO resolver configured — the WebView
 * fallback page remains as the last resort when this yields nothing.
 */
export async function fetchSearchFeed(topic: string): Promise<FeedItem[]> {
  const q = topic === 'For You' ? 'music mix' : `${topic} mix`;
  const cached = searchCache.get(q);
  if (cached && Date.now() - cached.at < SEARCH_TTL_MS) return cached.items;

  // InnerTube JSON is substantially more stable than scraping YouTube's
  // server-rendered HTML. Keep HTML parsing below as a compatibility fallback.
  try {
    const apiItems = await fetchInnerTubeSearch(q, topic);
    if (apiItems.length > 0) {
      searchCache.set(q, { at: Date.now(), items: apiItems });
      return apiItems;
    }
  } catch {
    /* try the HTML endpoint next */
  }

  const html = await btPlayer.webFetch(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=en`
  );
  const out: FeedItem[] = [];
  const seen = new Set<string>();
  const push = (id: string, title: string, creator: string, len?: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      uri: `https://www.youtube.com/watch?v=${id}`,
      title: decodeText(title),
      creator: decodeText(creator),
      topic,
      durationMs: len ? durMs(len) : 0,
      posterUri: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  };

  if (html) {
    // Classic server-rendered renderers (mobile results page).
    for (const key of ['videoRenderer', 'compactVideoRenderer']) {
      const chunks = html.split(`"${key}"`);
      for (let i = 1; i < chunks.length && out.length < 30; i++) {
        const c = chunks[i].slice(0, 3000);
        const id = c.match(/"videoId":"([\w-]{11})"/)?.[1];
        const title = c.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1];
        if (!id || !title) continue;
        const creator =
          c.match(/"longBylineText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          c.match(/"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          'Unknown';
        const len = c.match(/"lengthText":\{[\s\S]{0,220}?"simpleText":"(\d{1,2}:\d{2}(?::\d{2})?)"/)?.[1];
        push(id, title, creator, len);
      }
      if (out.length > 0) break;
    }

    // Newer lockup markup (contentId + title.content).
    if (out.length === 0) {
      const chunks = html.split('"lockupViewModel"');
      for (let i = 1; i < chunks.length && out.length < 30; i++) {
        const c = chunks[i].slice(0, 4000);
        const id = c.match(/"contentId":"([\w-]{11})"/)?.[1];
        const title = c.match(/"title":\{"content":"((?:[^"\\]|\\.)*)"/)?.[1];
        if (!id || !title) continue;
        const mIdx = c.indexOf('"metadataRows"');
        const meta = mIdx >= 0 ? c.slice(mIdx, mIdx + 900) : '';
        const contents = [...meta.matchAll(/"content":"([^"]+)"/g)].map((m) => m[1]);
        const creator = contents[0] ?? 'Unknown';
        const len = contents.find((s) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(s));
        push(id, title, creator, len);
      }
    }

    // Markup-agnostic last resort: any videoId in the page (YouTube reshuffles
    // renderer names constantly — this keeps the pool fed regardless).
    if (out.length === 0) {
      const re = /"videoId":"([\w-]{11})"/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null && out.length < 30) {
        const id = m[1];
        const tail = html.slice(m.index, m.index + 2500);
        const title =
          tail.match(/"title":\{[^}]*?"text":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          tail.match(/"title":"((?:[^"\\]|\\.)*)"/)?.[1] ??
          id;
        push(id, title, 'Unknown');
      }
    }
  }

  if (out.length > 0) searchCache.set(q, { at: Date.now(), items: out });
  return out;
}

// ─── direct stream resolution (offline pool + background music) ──────────────
// YouTube's `player` endpoint with mobile clients returns direct (unciphered)
// stream URLs. Tried in order: ANDROID → IOS → watch-page regex fallback.
const streamUrlCache = new Map<string, { url: string; at: number }>();
const STREAM_TTL_MS = 30 * 60_000;

function pickMuxedUrl(data: Record<string, unknown>): string | null {
  const sd = (data.streamingData ?? {}) as Record<string, unknown>;
  const formats = Array.isArray(sd.formats) ? (sd.formats as Record<string, unknown>[]) : [];
  const mp4 = formats.filter((f) => String(f.mimeType ?? '').includes('video/mp4') && f.url);
  mp4.sort((a, b) => Number(b.height ?? 0) - Number(a.height ?? 0));
  if (mp4.length > 0) return String(mp4[0].url);
  // Some clients only ship adaptive (video-only) MP4 — usable for video pool
  // only when an audio twin exists; skip rather than store silent files.
  return null;
}

function pickAudioUrl(data: Record<string, unknown>): string | null {
  const sd = (data.streamingData ?? {}) as Record<string, unknown>;
  const list = Array.isArray(sd.adaptiveFormats)
    ? (sd.adaptiveFormats as Record<string, unknown>[])
    : [];
  const audios = list.filter((f) => String(f.mimeType ?? '').startsWith('audio/') && f.url);
  if (audios.length === 0) return null;
  const m4a = audios.filter((f) => String(f.mimeType ?? '').includes('mp4'));
  const pool = m4a.length > 0 ? m4a : audios;
  pool.sort((a, b) => Number(b.bitrate ?? 0) - Number(a.bitrate ?? 0));
  return String(pool[0].url);
}

async function playerApiUrl(
  videoId: string,
  clientName: string,
  clientVersion: string
): Promise<Record<string, unknown> | null> {
  const body = JSON.stringify({
    context: {
      client: {
        clientName,
        clientVersion,
        hl: 'en',
        gl: 'US',
        ...(clientName === 'ANDROID' ? { androidSdkVersion: 30 } : {}),
      },
    },
    videoId,
    contentCheckOk: true,
    racyCheckOk: true,
  });
  const txt = await btPlayer.webPost(
    `https://www.youtube.com/youtubei/v1/player?key=${YT_WEB_KEY}&prettyPrint=false`,
    body
  );
  if (!txt) return null;
  try {
    return JSON.parse(txt) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Resolve a direct stream URL for a video id.
 * - `audioOnly` → best MP4 audio (background music mode).
 * - otherwise → highest muxed MP4 (plays with sound; offline pool files).
 * Returns null when YouTube offers no direct URL for this video.
 */
export function invalidateStreamUrl(videoId: string): void {
  streamUrlCache.delete(`${videoId}:v`);
  streamUrlCache.delete(`${videoId}:a`);
}

export async function resolveStreamUrl(videoId: string, audioOnly = false): Promise<string | null> {
  if (!videoId) return null;
  const key = `${videoId}:${audioOnly ? 'a' : 'v'}`;
  const hit = streamUrlCache.get(key);
  if (hit && Date.now() - hit.at < STREAM_TTL_MS) return hit.url;

  const clients: [string, string][] = [
    ['ANDROID', '19.09.37'],
    ['IOS', '20.10.3'],
  ];
  for (const [name, ver] of clients) {
    const data = await playerApiUrl(videoId, name, ver);
    if (!data) continue;
    const url = audioOnly ? pickAudioUrl(data) : pickMuxedUrl(data);
    if (url) {
      streamUrlCache.set(key, { url, at: Date.now() });
      return url;
    }
  }

  // Last resort: the watch page embeds ytInitialPlayerResponse for many
  // videos without signature encryption.
  try {
    const html = await btPlayer.webFetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`);
    if (html) {
      const m = html.match(/"url":"(https:\/\/[^"]*googlevideo\.com\/videoplayback[^"]*)"/);
      if (m) {
        const url = m[1].replace(/\\u0026/g, '&').replace(/\\u003d/g, '=').replace(/\\/g, '');
        if (!audioOnly || url.includes('mime=audio')) {
          streamUrlCache.set(key, { url, at: Date.now() });
          return url;
        }
      }
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** Silent topic fetch — returns items without touching the feed store. */
export async function fetchTopic(topic: string): Promise<FeedItem[]> {
  const base = useSettings.getState().streamResolverUrl.trim();
  if (!base) return fetchSearchFeed(topic);
  try {
    const url = `${base.replace(/\/$/, '')}/feed?topic=${encodeURIComponent(topic)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
    if (!res.ok) throw new Error(`resolver ${res.status}`);
    const data = (await res.json()) as ResolverResponse;
    if (!Array.isArray(data.items) || data.items.length === 0) throw new Error('empty resolver payload');
    return data.items.map((it, i) => ({
      id: it.id || `${topic}-${i}`,
      uri: it.url,
      title: it.title ?? 'Untitled',
      creator: it.creator ?? 'Unknown',
      topic: it.topic ?? topic,
      durationMs: it.durationMs ?? 0,
      posterUri: it.poster,
    }));
  } catch {
    // The optional remote resolver must never disable the built-in feed.
    return fetchSearchFeed(topic);
  }
}

export async function resolveFeed(topic: string): Promise<FeedItem[]> {
  const base = useSettings.getState().streamResolverUrl.trim();
  const store = useFeed.getState();
  store.setLoading(true);

  if (!base) {
    // No resolver → the signed-in Shorts feed or the YouTube WebView fallback
    // renders (first-build behaviour). Search-parsed items still feed the
    // offline pool through fetchTopic below.
    store.setResolverOk(false);
    store.setItems([]);
    return [];
  }

  try {
    const items = await fetchTopic(topic);
    if (items.length === 0) throw new Error('empty feed');
    store.setResolverOk(true);
    store.setItems(items);
    return items;
  } catch (e) {
    store.setResolverOk(false);
    store.setError(e instanceof Error ? e.message : 'resolver failed');
    return [];
  }
}
