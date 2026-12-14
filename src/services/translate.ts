// ─── ENGINE 4: ML Kit on-device translation helpers + live caption stream ─────
// translateCached: detect-source → translate → MMKV cache (0 repeat cost).
// useLiveCaptions: SpeechRecognizer → ML Kit → onLiveCaption events (Mode B).

import { useEffect, useRef, useState } from 'react';
import { createMMKV } from 'react-native-mmkv';
import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';

const mmkv = createMMKV({ id: 'bt-translate' });

function cacheKey(text: string, target: string): string {
  let h = 5381;
  const s = `${target}|${text}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `t${(h >>> 0).toString(36)}`;
}

/** Cached ML Kit translation; source auto-detected when blank/`auto`. */
export async function translateCached(text: string, source: string, target: string): Promise<string> {
  const clean = text.trim();
  if (!clean) return '';
  const key = cacheKey(clean, target);
  try {
    const hit = mmkv.getString(key);
    if (hit !== undefined) return hit;
  } catch {
    /* continue */
  }
  try {
    let src = source;
    if (!src || src === 'auto') {
      src = await btPlayer.translateDetect(clean);
      if (!src || src === 'und') return '';
    }
    if (src === target) return clean;
    const out = await btPlayer.translateText(clean, src, target);
    if (out) {
      try {
        mmkv.set(key, out);
      } catch {
        /* noop */
      }
    }
    return out;
  } catch {
    return '';
  }
}

export type Caption = { original: string; translated: string };

/**
 * Mode B live voice translate: while `active`, the native SpeechRecognizer
 * streams partials through ML Kit and this hook mirrors them as `caption`.
 * `sourceLang` blank = recognizer auto-detects the spoken language.
 */
export function useLiveCaptions(active: boolean, sourceLang: string): Caption | null {
  const [caption, setCaption] = useState<Caption | null>(null);
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    if (!active) {
      setCaption(null);
      void btPlayer.liveTranslateStop().catch(() => {});
      return;
    }
    void btPlayer
      .liveTranslateStart(sourceLang)
      .then((res) => {
        if (res === 'denied') setCaption({ original: 'MIC PERMISSION NEEDED', translated: '' });
        else if (res !== 'ok')
          setCaption({ original: 'LIVE TRANSLATE UNAVAILABLE', translated: '' });
      })
      .catch(() => setCaption({ original: 'LIVE TRANSLATE FAILED', translated: '' }));

    const sub = btPlayer.onLiveCaption((e) => {
      if (!activeRef.current) return;
      if (e.type === 'caption') {
        setCaption({ original: e.original ?? '', translated: e.translated ?? '' });
      } else if (e.type === 'unavailable') {
        setCaption({ original: 'SPEECH RECOGNIZER UNAVAILABLE', translated: '' });
      } else if (e.type === 'error') {
        setCaption({ original: e.message ?? 'LIVE TRANSLATE ERROR', translated: '' });
      }
    });
    return () => {
      sub.remove();
      void btPlayer.liveTranslateStop().catch(() => {});
    };
  }, [active, sourceLang]);

  return caption;
}

/** Prepare the ML Kit model pair (one ~30 MB download, then fully offline). */
export async function prepareTranslation(target: string): Promise<boolean> {
  try {
    const res = await btPlayer.translatePrepare('auto', target);
    return res === 'ok';
  } catch {
    return false;
  }
}

export function targetLang(): string {
  return useSettings.getState().subtitleTargetLang || 'en';
}
