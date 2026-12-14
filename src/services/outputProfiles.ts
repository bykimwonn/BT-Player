/**
 * Adaptive Output engine.
 *
 * Research basis (Android audio best practice):
 *  • Builtin speakers are small full-range drivers — sub-bass causes port
 *    noise/rattle and eats headroom, so we high-pass (cut subBass) and cap
 *    preAmp; stereo width is meaningless on one driver (widener → low).
 *  • A2DP Bluetooth typically rolls off below ~60 Hz (small buds + codec
 *    staging) and can sound narrow — gentle sub-bass lift + width lift.
 *  • Wired headphones/USB are generally neutral — leave the user's chain
 *    untouched.
 *
 * Profiles only write the non-EQ knobs (subBass/widener/preAmp) and only
 * when `adaptiveSound` is enabled; the user's EQ curve is never modified.
 * Every device change re-derives the knobs from the user's stored base, so
 * turning the toggle off (or editing knobs) is always one action away.
 */
import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';

export type OutputKind = 'speaker' | 'bluetooth' | 'wired';

export function kindFromEvent(e: {
  isBuiltinSpeaker?: boolean;
  isBluetooth?: boolean;
}): OutputKind {
  if (e.isBluetooth) return 'bluetooth';
  if (e.isBuiltinSpeaker) return 'speaker';
  return 'wired';
}

let currentKind: OutputKind = 'wired';

export function getCurrentOutputKind(): OutputKind {
  return currentKind;
}

const clamp = (v: number) => Math.max(0, Math.min(100, v));

/** Apply (or re-apply) the profile for a device kind. Safe to call often. */
export function applyOutputProfile(kind: OutputKind): void {
  currentKind = kind;
  const s = useSettings.getState();
  if (!s.adaptiveSound) return;

  const baseSub = Number(s.subBass) || 0;
  const baseWid = Number(s.widener) || 0;
  const basePre = Number(s.preAmp) || 0;

  if (kind === 'speaker') {
    btPlayer.dspSetKnob('subBass', clamp(baseSub - 30));
    btPlayer.dspSetKnob('widener', Math.min(baseWid, 20));
    btPlayer.dspSetKnob('preAmp', Math.min(basePre, 90));
  } else if (kind === 'bluetooth') {
    btPlayer.dspSetKnob('subBass', clamp(baseSub + 20));
    btPlayer.dspSetKnob('widener', clamp(baseWid + 15));
    btPlayer.dspSetKnob('preAmp', basePre);
  }
  // wired → neutral: the user's stored chain is already correct.
}
