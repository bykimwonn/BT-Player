import { Asset, AssetField, MediaType, Query, requestPermissionsAsync } from 'expo-media-library';
import { gatekeep, currentGatekeeperOpts, type LibraryTrack } from '../stores/libraryStore';
import { useLibrary } from '../stores/libraryStore';

/** Rip tags like `(MP3_160K)` / `(128kbps)` are download noise, not metadata. */
const RIP_TAG =
  /\s*\((?:MP3[\s_-]?\d{2,4}\s?K|\d{2,4}\s?(?:kbps|K)|V0|V2|320|128|192|256)\)/gi;

export function stripRipTags(text: string): string {
  let out = text;
  let prev = '';
  while (out !== prev) {
    prev = out;
    out = out.replace(RIP_TAG, '');
  }
  return out.replace(/\s{2,}/g, ' ').trim() || text;
}

function parseName(filename: string): { title: string; artist: string } {
  const base = filename.replace(/\.[a-z0-9]+$/i, '');
  const dash = base.match(/^(.+?)\s+-\s+(.+)$/);
  if (dash) return { artist: dash[1].trim(), title: stripRipTags(dash[2].trim()) };
  return { artist: 'Unknown Artist', title: stripRipTags(base) };
}

async function resolveUris(ids: string[], currentTracks: LibraryTrack[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const existing = new Map(currentTracks.map((track) => [track.id, track.uri]));
  const missing = ids.filter((id) => {
    const uri = existing.get(id);
    if (uri) out.set(id, uri);
    return !uri;
  });
  const CONCURRENCY = 20;
  for (let i = 0; i < missing.length; i += CONCURRENCY) {
    const batch = missing.slice(i, i + CONCURRENCY);
    const uris = await Promise.all(
      batch.map((id) =>
        new Asset(id)
          .getUri()
          .then((u) => u)
          .catch(() => null)
      )
    );
    batch.forEach((id, idx) => {
      const uri = uris[idx];
      if (uri) out.set(id, uri);
    });
  }
  return out;
}

/**
 * Smart Gatekeeper scan: MediaStore query → duration/name exclusion → URI
 * resolution → store. Nothing shorter than the configured minimum, nothing on
 * the exclusion list, ever reaches the queue.
 */
let scanInFlight: Promise<void> | null = null;

export function scanLibrary(): Promise<void> {
  if (scanInFlight) return scanInFlight;
  scanInFlight = performLibraryScan().finally(() => {
    scanInFlight = null;
  });
  return scanInFlight;
}

async function performLibraryScan(): Promise<void> {
  const store = useLibrary.getState();
  store.setScanState('scanning');
  try {
    const perm = await requestPermissionsAsync(false, ['audio']);
    if (!perm.granted) {
      store.setScanState('error', 'Media library permission denied');
      return;
    }

    const meta = await new Query()
      .eq(AssetField.MEDIA_TYPE, MediaType.AUDIO)
      .orderBy({ key: AssetField.MODIFICATION_TIME, ascending: false })
      .limit(5000)
      .exeForMetadata();

    const raw = meta
      .filter((m) => m.filename != null)
      .map((m) => {
        const { title, artist } = parseName(m.filename as string);
        return {
          id: m.id,
          uri: '',
          title,
          artist,
          durationMs: m.duration ?? 0,
          filename: m.filename as string,
          createdAt: m.creationTime ?? 0,
          modifiedAt: m.modificationTime ?? m.creationTime ?? 0,
        };
      });

    const { accepted, excluded } = gatekeep(raw, currentGatekeeperOpts());
    const uris = await resolveUris(accepted.map((t) => t.id), store.tracks);
    const tracks: LibraryTrack[] = accepted
      .filter((t) => uris.has(t.id))
      .map((t) => ({ ...t, uri: uris.get(t.id) as string }));

    store.setTracks(tracks, excluded);
  } catch (e) {
    store.setScanState('error', e instanceof Error ? e.message : 'scan failed');
  }
}
