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

function decodeText(s: string): string {
  return s.replace(/\\u0026/g, '&').replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
}

function durMs(s: string): number {
  const parts = s.split(':').map((p) => Number(p));
  if (parts.length === 0 || parts.some((n) => Number.isNaN(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0) * 1000;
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

/** Silent topic fetch — returns items without touching the feed store. */
export async function fetchTopic(topic: string): Promise<FeedItem[]> {
  const base = useSettings.getState().streamResolverUrl.trim();
  if (!base) return fetchSearchFeed(topic);
  try {
    const url = `${base.replace(/\/$/, '')}/feed?topic=${encodeURIComponent(topic)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`resolver ${res.status}`);
    const data = (await res.json()) as ResolverResponse;
    if (!Array.isArray(data.items)) throw new Error('bad payload');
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
    return [];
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
