import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';

export type OutputKind = 'speaker' | 'bluetooth' | 'wired';

type DeviceAudioProfile = {
  kind: OutputKind;
  bassOffset: number;
  widthOffset: number;
  updatedAt: number;
};

export function kindFromEvent(e: {
  isBuiltinSpeaker?: boolean;
  isBluetooth?: boolean;
}): OutputKind {
  if (e.isBluetooth) return 'bluetooth';
  if (e.isBuiltinSpeaker) return 'speaker';
  return 'wired';
}

let currentKind: OutputKind = 'wired';
let currentDeviceName = 'Unknown output';

export function getCurrentOutputKind(): OutputKind {
  return currentKind;
}

const normalizeName = (name: string) => name.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
const clamp = (v: number) => Math.max(0, Math.min(100, v));

/**
 * Derive conservative defaults when Android first reports an output, then cache
 * them locally under the output's product name. We do not guess a model's FR
 * curve from a web search: unknown headphones get a slight bass foundation,
 * phone speakers get restrained bass, and wired output stays neutral.
 */
function getOrCreateProfile(name: string, kind: OutputKind): DeviceAudioProfile {
  const settings = useSettings.getState();
  const key = normalizeName(name) || kind;
  const cached = settings.deviceAudioProfiles[key];
  if (cached) return cached;

  const speakerLike = kind === 'speaker' || /speaker|soundbar|homepod|nest audio/i.test(name);
  const profile: DeviceAudioProfile = {
    kind,
    bassOffset: speakerLike ? -22 : kind === 'bluetooth' ? 10 : 0,
    widthOffset: speakerLike ? -15 : kind === 'bluetooth' ? 8 : 0,
    updatedAt: Date.now(),
  };
  settings.set('deviceAudioProfiles', { ...settings.deviceAudioProfiles, [key]: profile });
  return profile;
}

/** Apply output-specific adjustments without replacing the selected EQ curve. */
export function applyOutputProfile(kind: OutputKind, name = currentDeviceName): void {
  currentKind = kind;
  currentDeviceName = name || 'Unknown output';
  const s = useSettings.getState();
  if (!s.adaptiveSound) return;

  const profile = getOrCreateProfile(currentDeviceName, kind);
  btPlayer.dspSetKnob('subBass', clamp((Number(s.subBass) || 0) + profile.bassOffset));
  btPlayer.dspSetKnob('widener', clamp((Number(s.widener) || 0) + profile.widthOffset));
  // The limiter remains enabled globally; output profiles never add gain.
  btPlayer.dspSetKnob('preAmp', Math.min(90, Number(s.preAmp) || 0));
}
