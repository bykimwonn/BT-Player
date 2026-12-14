// ─── ENGINE 5: 1-Tap BT IDENTIFY — 6s ambient capture → AudD recognition ──────
// Native capture (16 kHz mono WAV) → multipart POST https://api.audd.io/ →
// exact title / artist / album / release year / artwork / song link.

import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';

export type IdentifyResult = {
  title: string;
  artist: string;
  album: string;
  year: string;
  artworkUrl: string | null;
  songLink: string | null;
};

type AudDResponse = {
  status: 'success' | 'error';
  error?: { error_message?: string };
  result?: {
    title?: string;
    artist?: string;
    album?: string;
    release_date?: string;
    song_link?: string;
    apple_music?: {
      artwork?: { url?: string };
      releaseDate?: string;
    };
    spotify?: {
      album?: { images?: { url?: string }[] };
    };
  };
};

/** Capture ~6 s of ambient audio and recognize it. Throws user-facing text. */
export async function identifySong(): Promise<IdentifyResult> {
  const permission = await btPlayer.requestRecordAudioPermission();
  if (permission?.granted !== true) throw new Error('MIC PERMISSION NEEDED');

  const path = await btPlayer.identifyCaptureMic(6);
  if (path === 'denied') throw new Error('MIC PERMISSION NEEDED');
  if (!path) throw new Error('CAPTURE FAILED — TRY AGAIN');

  const form = new FormData();
  form.append('file', {
    uri: path.startsWith('file://') ? path : `file://${path}`,
    name: 'bt_identify.wav',
    type: 'audio/wav',
  } as never);
  form.append('method', 'recognize');
  form.append('return', 'apple_music,spotify');
  const token = useSettings.getState().auddToken.trim();
  if (token) form.append('api_token', token);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let data: AudDResponse;
  let res: Response;
  try {
    res = await fetch('https://api.audd.io/', {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.toLowerCase().includes('abort')) {
      throw new Error('IDENTIFY TIMED OUT — CHECK CONNECTION');
    }
    throw new Error('NETWORK FAILED — CHECK CONNECTION');
  } finally {
    clearTimeout(timeout);
  }
  try {
    data = (await res.json()) as AudDResponse;
  } catch {
    throw new Error(
      res.ok ? 'AUDD RETURNED BAD DATA — TRY AGAIN' : `AUDD HTTP ${res.status} — TRY LATER`
    );
  }

  if (data.status !== 'success' || !data.result?.title) {
    throw new Error(data.error?.error_message?.toUpperCase() || 'NO MATCH — PLAY IT LOUDER');
  }

  const r = data.result;
  const artwork =
    r.apple_music?.artwork?.url?.replace('{w}x{h}', '400x400') ??
    r.spotify?.album?.images?.[0]?.url ??
    null;
  const year =
    (r.release_date ?? r.apple_music?.releaseDate ?? '').slice(0, 4) || '';

  return {
    title: r.title ?? '',
    artist: r.artist ?? '',
    album: r.album ?? '',
    year,
    artworkUrl: artwork,
    songLink: r.song_link ?? null,
  };
}
