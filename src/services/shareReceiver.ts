import { btPlayer } from '../native/btPlayer';

export type SharedPayload = { text: string; receivedAt: number };

type ShareListener = (payload: SharedPayload) => void;
const listeners = new Set<ShareListener>();
let lastPayload: SharedPayload | null = null;

/**
 * ACTION_SEND bridge. The native module emits `onShareText` for text/plain
 * intents (TikTok / YouTube / Instagram / Facebook / X) and clipboard shares;
 * boot also drains any payload that launched the app.
 */
export function startShareReceiver(): () => void {
  const sub = btPlayer.onShareText((e) => {
    const payload: SharedPayload = { text: e.text, receivedAt: Date.now() };
    lastPayload = payload;
    listeners.forEach((l) => l(payload));
  });

  btPlayer
    .getSharedText()
    .then((text) => {
      if (text && text.trim()) {
        const payload: SharedPayload = { text, receivedAt: Date.now() };
        lastPayload = payload;
        btPlayer.clearSharedText();
        listeners.forEach((l) => l(payload));
      }
    })
    .catch(() => {});

  return () => sub.remove();
}

export function onSharedText(cb: ShareListener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function peekSharedText(): SharedPayload | null {
  return lastPayload;
}

export function consumeSharedText(): void {
  lastPayload = null;
  try {
    btPlayer.clearSharedText();
  } catch {
    /* already cleared */
  }
}
