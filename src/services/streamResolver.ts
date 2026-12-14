import type { FeedItem } from '../stores/feedStore';
import { useFeed } from '../stores/feedStore';
import { useSettings } from '../stores/settingsStore';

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
/** Silent topic fetch — returns items without touching the feed store. */
export async function fetchTopic(topic: string): Promise<FeedItem[]> {
  const base = useSettings.getState().streamResolverUrl.trim();
  if (!base) return [];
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
