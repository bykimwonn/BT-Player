import { Directory, File, Paths } from 'expo-file-system';
import type { VaultItem } from '../stores/vaultStore';

function sanitize(name: string): string {
  return name.replace(/[^\w.\- ]+/g, '_').slice(0, 60) || 'download';
}

function extFor(uri: string, kind: 'audio' | 'video'): string {
  const m = uri.match(/\.([a-z0-9]{2,5})(?:\?|$)/i);
  if (m) return m[1].toLowerCase();
  return kind === 'video' ? 'mp4' : 'mp3';
}

/**
 * Downloads a shared/resolved URL into the private Vault directory with
 * `File.downloadFileAsync` (+ idempotent guard so double-taps never duplicate).
 */
export async function downloadToVaultFile(
  url: string,
  title: string,
  kind: 'audio' | 'video' = 'video'
): Promise<Omit<VaultItem, 'addedAt'> | null> {
  try {
    const dir = new Directory(Paths.document, 'vault');
    if (!dir.exists) dir.create({ intermediates: true });

    const id = hashId(url);
    const filename = `${sanitize(title)}-${id.slice(0, 8)}.${extFor(url, kind)}`;
    const dest = new File(dir, filename);

    const downloaded = await File.downloadFileAsync(url, dest, { idempotent: true });
    if (!downloaded.exists) return null;

    return {
      id,
      uri: downloaded.uri,
      title,
      artist: 'Downloaded',
      durationMs: 0,
      kind,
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
