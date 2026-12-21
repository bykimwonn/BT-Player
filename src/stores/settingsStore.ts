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
  | 'balanced'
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
  streamResolverUrl: string; // HTTPS audio-stream resolver for online music playlist matches
  youtubeConnected: boolean;
  // Feed and its offline rolling pool remain available independently of Theater.
  poolDataMode: 'WIFI_AGGRESSIVE' | 'SMART_MOBILE' | 'WIFI_ONLY';
  poolTargetSize: number;
  customFeedTopics: string[];
  feedTopic: string;
  translateEnabled: boolean;
  subtitleTargetLang: string;
  auddToken: string;

  // dsp / eq
  activePreset: EQPresetId;
  customEq: number[]; // 10 gains, dB ±12
  subBass: number; // 0–100
  widener: number; // 0–100
  preAmp: number; // 0–100
  nightCinema: boolean;
  limiterThresholdDb: number;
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
  /** Exact Bluetooth output names explicitly allowed to resume playback. */
  autoPlayDevices: string[];
  /** Per-output acoustic defaults cached locally by normalized product name. */
  deviceAudioProfiles: Record<string, { kind: 'speaker' | 'bluetooth' | 'wired'; bassOffset: number; widthOffset: number; updatedAt: number }>;
  reduceTransparency: boolean;
};

export const DEFAULT_EQ: Record<EQPresetId, number[]> = {
  // Balanced default: gentle bass foundation, neutral mids/highs, safe headroom.
  balanced: [2, 1.5, 0.5, 0, 0, 0, 0, 0, 0, 0],
  // Optional manual signature curve; never auto-selected by a device name.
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
  balanced: { subBass: 38, widener: 25 },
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
      streamResolverUrl: '',
      youtubeConnected: false,
      poolDataMode: 'WIFI_AGGRESSIVE',
      poolTargetSize: 3000,
      customFeedTopics: [],
      feedTopic: 'For You',
      translateEnabled: false,
      subtitleTargetLang: 'en',
      auddToken: '',

      activePreset: 'balanced',
      customEq: [...DEFAULT_EQ.custom],
      subBass: 38,
      widener: 25,
      preAmp: 0,
      nightCinema: false,
      limiterThresholdDb: -1.0,

      lastSession: null,

      vaultAuthEnabled: true,
      autostartHintShown: false,
      batteryHintShown: false,

      theme: 'orange',
      stageGyroTilt: true,
      adaptiveSound: true,
      autoPlayDevices: [],
      deviceAudioProfiles: {},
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
      version: 1,
      migrate: (persisted, version) => {
        const state = { ...(persisted as Partial<SettingsState>) };
        state.auddToken ??= '';
        state.subtitleTargetLang ??= 'en';
        state.translateEnabled ??= false;
        state.feedTopic ??= 'For You';
        state.customFeedTopics ??= [];
        state.poolDataMode ??= 'WIFI_AGGRESSIVE';
        state.poolTargetSize ??= 3000;
        // The former app default forced the vendor-specific signature curve.
        // Upgrade that old default to neutral-with-bass; future manual choices stay intact.
        if (version === 0 && state.activePreset === 'musungo') {
          return { ...state, activePreset: 'balanced', customEq: [...DEFAULT_EQ.balanced], subBass: 38, widener: 25 };
        }
        return state;
      },
      partialize: (s) => {
        const { set, applyPreset, setCustomBand, toggleFavorite, ...rest } = s;
        return rest;
      },
    }
  )
);
