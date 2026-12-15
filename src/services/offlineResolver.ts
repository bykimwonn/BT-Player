import { useSettings } from '../stores/settingsStore';

export type AuthorizedOfflineCandidate = {
  id: string;
  url: string;
  title: string;
  creator: string;
  topic: string;
  durationMs: number;
};

type ResolverFeedPayload = {
  items?: {
    id?: string;
    url?: string;
    title?: string;
    creator?: string;
    topic?: string;
    durationMs?: number;
  }[];
};

/**
 * Offline Vault's only candidate source: the configured authorized resolver.
 * This endpoint must return direct HTTPS MP4 links; no YouTube page/player
 * resolution or fallback is attempted here.
 */
export async function fetchAuthorizedOfflineCandidates(topic: string): Promise<AuthorizedOfflineCandidate[]> {
  const configuredUrl = useSettings.getState().streamResolverUrl.trim();
  if (!configuredUrl) {
    throw new Error('Set an authorized direct-MP4 Stream resolver in Settings to use Offline Vault.');
  }

  let base: URL;
  try {
    base = new URL(configuredUrl);
  } catch {
    throw new Error('The configured Stream resolver URL is invalid.');
  }
  if (base.protocol !== 'https:') {
    throw new Error('The authorized Stream resolver must use HTTPS.');
  }

  const trimmedBase = configuredUrl.replace(/\/$/, '');
  const feedUrl = new URL(`${trimmedBase}/feed`);
  feedUrl.searchParams.set('topic', topic);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  const response = await fetch(feedUrl.toString(), {
    signal: controller.signal,
    headers: { Accept: 'application/json' },
  }).finally(() => clearTimeout(timeout));
  if (!response.ok) throw new Error(`Authorized resolver returned HTTP ${response.status}`);

  const payload = (await response.json()) as ResolverFeedPayload;
  if (!Array.isArray(payload.items)) {
    throw new Error('Authorized resolver returned an invalid feed payload.');
  }

  const result: AuthorizedOfflineCandidate[] = [];
  const seen = new Set<string>();
  for (const item of payload.items) {
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    if (!isAllowedMp4(url)) continue;
    const parsed = new URL(url);
    const id = (item.id?.trim() || `${parsed.host}${parsed.pathname}`).slice(0, 240);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      url,
      title: item.title ?? 'Untitled',
      creator: item.creator ?? 'Unknown',
      topic: item.topic ?? topic,
      durationMs: item.durationMs ?? 0,
    });
  }

  if (result.length === 0) {
    throw new Error('Resolver returned no authorized direct HTTPS MP4 URLs; YouTube pages are not downloadable.');
  }
  return result;
}

function isAllowedMp4(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const blocked = ['youtube.com', 'youtube-nocookie.com', 'youtu.be', 'googlevideo.com'];
    return url.protocol === 'https:' &&
      url.pathname.toLowerCase().endsWith('.mp4') &&
      !blocked.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}
