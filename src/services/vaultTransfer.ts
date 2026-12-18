import { Directory, File, Paths } from 'expo-file-system';
import type { VaultItem } from '../stores/vaultStore';

function sanitize(name: string): string {
  return name.replace(/[^\w.\- ]+/g, '_').slice(0, 60) || 'download';
}

const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac', 'weba']);

function extFor(uri: string): string | null {
  const m = uri.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  const ext = m?.[1]?.toLowerCase();
  return ext && AUDIO_EXTENSIONS.has(ext) ? ext : null;
}

/**
 * Downloads a shared audio URL into the private Vault directory with
 * `File.downloadFileAsync` (+ idempotent guard so double-taps never duplicate).
 */
export async function downloadToVaultFile(
  url: string,
  title: string,
): Promise<Omit<VaultItem, 'addedAt'> | null> {
  try {
    const extension = extFor(url);
    if (!extension) return null;
    const dir = new Directory(Paths.document, 'vault');
    if (!dir.exists) dir.create({ intermediates: true });

    const id = hashId(url);
    const filename = `${sanitize(title)}-${id.slice(0, 8)}.${extension}`;
    const dest = new File(dir, filename);

    const downloaded = await File.downloadFileAsync(url, dest, { idempotent: true });
    if (!downloaded.exists) return null;

    return {
      id,
      uri: downloaded.uri,
      title,
      artist: 'Downloaded',
      durationMs: 0,
      kind: 'audio',
    };
  } catch {
    return null;
  }
}

export async function deleteVaultFile(uri: string): Promise<void> {
  try {
    if (!uri.startsWith(Paths.document.uri)) return; // never touch files outside the vault
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    /* best effort */
  }
}

function hashId(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}
