// ─── ENGINE 4: Auto English subtitles via OpenSubtitles REST ───────────────────
// Standard 64-bit file hash (native) + cleaned title/year → highest-rated
// English .srt → saved beside the movie as <filename>.en.srt (MediaStore) →
// bound with the existing ±0.1 s sync offset. Requires an Api-Key (Settings).

import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';
import { parseSubtitles, type Cue } from './subtitles';

const API = 'https://api.opensubtitles.com/api/v1';

type SubSearchItem = {
  attributes?: {
    language?: string;
    hearing_impaired?: boolean;
    release?: string;
    ratings?: number;
    moviehash_match?: boolean;
    files?: { file_id?: number; file_name?: string }[];
  };
};

function cleanTitle(name: string): { title: string; year: string } {
  const base = name.replace(/\.[a-z0-9]+$/i, '');
  const yearMatch = base.match(/(19|20)\d{2}/);
  const year = yearMatch ? yearMatch[0] : '';
  const title = base
    .replace(/[._]+/g, ' ')
    .replace(/\b(1080p|720p|2160p|4k|x264|x265|hevc|bluray|webrip|web-dl|hdrip|hdtv|aac|dts|ddp?5?\.\d|remux)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, year };
}

/**
 * Find + download the best-rated English subtitle for a local movie.
 * Returns parsed cues on success, or null (never throws — caller shows state).
 */
export async function fetchEnglishSubs(opts: {
  uri: string;
  filename: string;
  durationMs: number;
}): Promise<Cue[] | null> {
  if (opts.durationMs > 0 && opts.durationMs < 10 * 60 * 1000) return null; // <10 min skip
  const key = useSettings.getState().opensubKey.trim();
  if (!key) return null;

  const hash = await btPlayer.osdbHash(opts.uri);
  if (!hash || hash === '0') return null;

  const { title, year } = cleanTitle(opts.filename);
  if (!title) return null;

  try {
    const params = new URLSearchParams({
      query: title.toLowerCase(),
      languages: 'en',
      order_by: 'download_count',
      order_direction: 'desc',
    });
    if (year) params.set('year', year);
    if (/^[a-f0-9]{16}$/i.test(hash)) params.set('moviehash', hash.toLowerCase());
    const canonicalParams = new URLSearchParams([...params.entries()].sort(([a], [b]) => a.localeCompare(b)));
    const searchRes = await fetch(`${API}/subtitles?${canonicalParams.toString()}`, {
      headers: { Accept: 'application/json', 'Api-Key': key, 'User-Agent': 'BT Player v1.0.0' },
    });
    if (!searchRes.ok) return null;
    const payload = (await searchRes.json()) as { data?: SubSearchItem[] };
    const list = payload.data ?? [];
    const en = list.filter((i) => i.attributes?.language === 'en' && i.attributes?.files?.length);
    if (en.length === 0) return null;
    en.sort((a, b) =>
      Number(!!b.attributes?.moviehash_match) - Number(!!a.attributes?.moviehash_match) ||
      (b.attributes?.ratings ?? 0) - (a.attributes?.ratings ?? 0)
    );
    const fileId = en[0].attributes?.files?.[0]?.file_id;
    if (!fileId) return null;

    // The new API returns a short-lived direct link for the file.
    const dlRes = await fetch(`${API}/download`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Api-Key': key,
        'Content-Type': 'application/json',
        'User-Agent': 'BT Player v1.0.0',
      },
      body: JSON.stringify({ file_id: fileId }),
    });
    if (!dlRes.ok) return null;
    const dl = (await dlRes.json()) as { link?: string };
    if (!dl.link) return null;

    const textRes = await fetch(dl.link);
    if (!textRes.ok) return null;
    const text = await textRes.text();
    const cues = parseSubtitles(text);
    if (cues.length === 0) return null;

    // Persist beside the movie: <movie_filename>.en.srt
    const sidecarName = `${opts.filename.replace(/\.[a-z0-9]+$/i, '')}.en.srt`;
    void btPlayer.saveSidecarFile(opts.uri, sidecarName, text).catch(() => {});
    return cues;
  } catch {
    return null;
  }
}
