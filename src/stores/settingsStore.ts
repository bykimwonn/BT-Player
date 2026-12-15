import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createMMKV } from 'react-native-mmkv';
import type { ThemeId } from '../theme';

const mmkv = createMMKV({ id: 'bt-player-settings' });

const mmkvStorage = {
  getItem: (name: string) => mmkv.getString(name) ?? null,
  setItem: (name: string, value: string) => mmkv.set(name, value),
  removeItem: (name: string) => void mmkv.remove(name),
};

export type EQPresetId =
  | 'musungo'
  | 'amapiano'
  | 'deepSub'
  | 'vocalStudy'
  | 'nightCinema'
  | 'phoneSafe'
  | 'flat'
  | 'custom';

export type SettingsState = {
  // playback
  crossfadeSeconds: number; // 0–12
  gaplessEnabled: boolean;
  defaultSleepMinutes: number; // 0 = off
  volumePercent: number; // 0–150
  /** App-managed ceiling only; not a calibrated acoustic dB limit. */
  hearingProtectionEnabled: boolean;
  hearingProtectionLimitPercent: number; // 40–100
  autoLoudnessEnabled: boolean;
  autoEqEnabled: boolean;
  autoEqStrength: number; // 0–100
  hearingAutoReduceEnabled: boolean;
  hearingExposureMinutes: number;
  hearingExposureWeekStart: number;
  hearingLastWarningAt: number;
  // library / gatekeeper
  minDurationSec: number; // default 30
  excludeWhatsApp: boolean;
  excludeCallRecordings: boolean;
  excludeStatus: boolean;
  autoScanOnLaunch: boolean;

  favorites: Record<string, true>;

  // connected accounts (Module 1)
  youtubeConnected: boolean;

  // rolling offline pool (Module 3)
  poolDataMode: 'WIFI_AGGRESSIVE' | 'SMART_MOBILE' | 'WIFI_ONLY';
  poolTargetSize: number; // 500 | 1000 | 2000 | 3000
  // dsp / eq
  activePreset: EQPresetId;
  customEq: number[]; // 10 gains, dB ±12
  subBass: number; // 0–100
  widener: number; // 0–100
  preAmp: number; // 0–100
  nightCinema: boolean;
  limiterThresholdDb: number;
  // video / theater
  defaultSpeed: number; // 0.5–2.0
  subtitleSyncSec: number; // −5..+5
  pinchMode: 'fit' | 'fill';
  doubleTapSeekSec: 5 | 10 | 15 | 30;
  ghostRememberPosition: boolean;
  // feed
  streamResolverUrl: string;
  auddToken: string; // ENGINE 5: AudD API key for 1-tap IDENTIFY (empty = anonymous)
  translateEnabled: boolean; // ENGINE 4: TRANSLATE → EN toggle on HUD / feed
  subtitleTargetLang: string; // ENGINE 4: ML Kit target (en default)
  opensubKey: string; // ENGINE 4: OpenSubtitles Api-Key for auto .srt fetch
  feedTopic: string;
  /** User-added feed topics beyond the built-in TOPICS list. */
  customFeedTopics: string[];
  /** Last playing track + position — powers the Home "continue" card. */
  lastSession: {
    id: string;
    uri: string;
    title: string;
    artist: string;
    durationMs: number;
    positionMs: number;
    at: number;
  } | null;
  prebufferCount: number; // default 2
  // vault
  vaultAuthEnabled: boolean;
  // anti-kill
  autostartHintShown: boolean;
  batteryHintShown: boolean;
  // appearance
  /** App skin — see THEMES in src/theme. Applied via full JS reload. */
  theme: ThemeId;
  stageGyroTilt: boolean;
  /** Adaptive Output engine — auto-tune DSP for the connected output. */
  adaptiveSound: boolean;
  reduceTransparency: boolean;
};

export const DEFAULT_EQ: Record<EQPresetId, number[]> = {
  // Musungo Signature — locked: exact 10-band curve, knobs Sub-Bass 40 / Widener 40.
  musungo: [5.5, 4.5, 2, -1.5, 0, 0, 2.5, 2.5, 4, 4],
  amapiano: [7, 5.5, 3, 1.5, 0, 0.5, 1, 1.5, 1, 0.5],
  deepSub: [8, 6, 3, 1, 0, -1, -1, 0, 0, 0],
  vocalStudy: [-3, -2, 0, 1.5, 3, 4, 3, 1.5, 0, -1],
  nightCinema: [4, 3, 1, 0, -1, 1, 3.5, 4, 2, 1],
  phoneSafe: [-12, -6, -2, 0, 1, 1, 0, 0, 0, 0],
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  custom: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

export const PRESET_KNOBS: Record<EQPresetId, { subBass: number; widener: number }> = {
  musungo: { subBass: 45, widener: 40 },
  amapiano: { subBass: 60, widener: 30 },
  deepSub: { subBass: 80, widener: 10 },
  vocalStudy: { subBass: 20, widener: 50 },
  nightCinema: { subBass: 35, widener: 60 },
  phoneSafe: { subBass: 10, widener: 20 },
  flat: { subBass: 0, widener: 0 },
  custom: { subBass: 30, widener: 30 },
};

export const EQ_LABELS = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];

type SettingsActions = {
  set: <K extends keyof SettingsState>(key: K, value: SettingsState[K]) => void;
  toggleFavorite: (id: string) => void;
  applyPreset: (id: EQPresetId) => void;
  setCustomBand: (index: number, gain: number) => void;
};

export const useSettings = create<SettingsState & SettingsActions>()(
  persist(
    (set, get) => ({
      crossfadeSeconds: 4,
      gaplessEnabled: true,
      defaultSleepMinutes: 0,
      volumePercent: 80,
      hearingProtectionEnabled: true,
      hearingProtectionLimitPercent: 100,
      autoLoudnessEnabled: true,
      autoEqEnabled: true,
      autoEqStrength: 55,
      hearingAutoReduceEnabled: true,
      hearingExposureMinutes: 0,
      hearingExposureWeekStart: 0,
      hearingLastWarningAt: 0,

      minDurationSec: 30,
      excludeWhatsApp: true,
      excludeCallRecordings: true,
      excludeStatus: true,
      autoScanOnLaunch: true,
      favorites: {},

      youtubeConnected: false,

      poolDataMode: 'WIFI_AGGRESSIVE',
      poolTargetSize: 3000,

      activePreset: 'musungo',
      customEq: [...DEFAULT_EQ.custom],
      subBass: 45,
      widener: 40,
      preAmp: 0,
      nightCinema: false,
      limiterThresholdDb: -1.0,

      defaultSpeed: 1.0,
      subtitleSyncSec: 0,
      pinchMode: 'fit',
      doubleTapSeekSec: 10,
      ghostRememberPosition: true,

      streamResolverUrl: '',
      auddToken: '',
      translateEnabled: false,
      subtitleTargetLang: 'en',
      opensubKey: '',
      feedTopic: 'For You',
      customFeedTopics: [],
      lastSession: null,
      prebufferCount: 2,

      vaultAuthEnabled: true,
      autostartHintShown: false,
      batteryHintShown: false,

      theme: 'orange',
      stageGyroTilt: true,
      adaptiveSound: true,
      reduceTransparency: false,

      set: (key, value) => set({ [key]: value } as Partial<SettingsState>),
      toggleFavorite: (id) =>
        set((st) => {
          const favorites = { ...st.favorites };
          if (favorites[id]) delete favorites[id];
          else favorites[id] = true;
          return { favorites };
        }),
      applyPreset: (id) => {
        const knobs = PRESET_KNOBS[id];
        set({
          activePreset: id,
          customEq: id === 'custom' ? get().customEq : [...DEFAULT_EQ[id]],
          subBass: knobs.subBass,
          widener: knobs.widener,
          nightCinema: id === 'nightCinema',
        });
      },
      setCustomBand: (index, gain) => {
        const next = [...get().customEq];
        next[index] = Math.max(-12, Math.min(12, gain));
        set({ customEq: next, activePreset: 'custom' });
      },
    }),
    {
      name: 'bt-settings',
      storage: createJSONStorage(() => mmkvStorage),
      partialize: (s) => {
        const { set, applyPreset, setCustomBand, toggleFavorite, ...rest } = s;
        return rest;
      },
    }
  )
);
