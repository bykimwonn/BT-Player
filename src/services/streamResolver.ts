import type { FeedItem } from '../stores/feedStore';
import { useFeed } from '../stores/feedStore';
import { useSettings } from '../stores/settingsStore';

type ResolverResponse = {
  items?: {
    id?: string;
    url?: string;
    title?: string;
    creator?: string;
    topic?: string;
    durationMs?: number;
    poster?: string;
  }[];
};

let latestResolveRequest = 0;

/**
 * Configurable stream resolver. The online feed remains usable without one:
 * FeedScreen switches to its YouTube WebView discovery fallback when the URL
 * is blank or the configured endpoint does not return a usable item list.
 */
/** Silent topic fetch — returns items without touching the feed store. */
export async function fetchTopic(topic: string): Promise<FeedItem[]> {
  const base = useSettings.getState().streamResolverUrl.trim();
  if (!base) return [];

  const normalizedBase = base.replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const url = `${normalizedBase}/feed?topic=${encodeURIComponent(topic)}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`resolver returned HTTP ${res.status}`);
    const data = (await res.json()) as ResolverResponse;
    if (!Array.isArray(data.items)) throw new Error('resolver response must contain an items array');

    return data.items.flatMap((it, i) => {
      const uri = it.url?.trim();
      if (!uri || !/^https?:\/\//i.test(uri)) return [];
      return [{
        id: it.id?.trim() || `${topic}-${i}`,
        uri,
        title: it.title?.trim() || 'Untitled',
        creator: it.creator?.trim() || 'Unknown',
        topic: it.topic?.trim() || topic,
        durationMs: Number.isFinite(it.durationMs) ? Math.max(0, it.durationMs as number) : 0,
        posterUri: it.poster,
      }];
    });
  } catch {
    // A failing resolver never blocks the built-in WebView fallback.
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

export async function resolveFeed(topic: string): Promise<FeedItem[]> {
  const requestId = ++latestResolveRequest;
  const base = useSettings.getState().streamResolverUrl.trim();
  const store = useFeed.getState();
  store.setLoading(true);

  if (!base) {
    if (requestId === latestResolveRequest) {
      store.setResolverOk(false);
      store.setItems([]);
    }
    return [];
  }

  const items = await fetchTopic(topic);
  // Topic switches or URL edits can overlap a slow request; only the newest
  // request is allowed to replace the visible feed state.
  if (requestId !== latestResolveRequest) return [];

  if (items.length > 0) {
    store.setResolverOk(true);
    store.setItems(items);
    return items;
  }

  store.setResolverOk(false);
  store.setItems([]);
  store.setError('Resolver returned no usable videos. Check its URL and /feed response.');
  return [];
}
