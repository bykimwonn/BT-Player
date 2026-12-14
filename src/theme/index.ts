// BT Player theme layer — "Tactile Cyber-Hardware" base spec + swappable skins.
//
// Structure is split so a theme switch is instant + total:
//   • fonts / radius / spacing / hardware are static geometry → StyleSheet-safe.
//   • `colors` is ONE palette object captured by every StyleSheet at module
//     load. To re-skin the whole app (home AND stage AND lists), the JS bundle
//     is reloaded after the new theme id is persisted — boot then rebuilds
//     `colors` from MMKV BEFORE any screen module evaluates.
//     (Settings → App theme → `btPlayer.reloadApp()`.)
//
// Themes: 6 skins. Each overrides a subset of the base palette; anything it
// does not declare falls back to the base value.

import { createMMKV } from 'react-native-mmkv';

export type ThemeId = 'orange' | 'cyan' | 'crimson' | 'emerald' | 'violet' | 'mono';

export type Palette = {
  bg: string;
  surface: string;
  surfaceRaised: string;
  accent: string;
  accentSoft: string;
  cyan: string;
  cyanSoft: string;
  text: string;
  textDim: string;
  textFaint: string;
  danger: string;
  success: string;
  warn: string;
  hairline: string;
  glass: string;
  glassBorder: string;
};

const base: Palette = {
  bg: '#060709',
  surface: '#111318',
  surfaceRaised: '#1F242D',
  accent: '#FF6B00',
  accentSoft: 'rgba(255, 107, 0, 0.16)',
  cyan: '#00E5FF',
  cyanSoft: 'rgba(0, 229, 255, 0.14)',
  text: '#E8ECF1',
  textDim: '#8A93A3',
  textFaint: '#4A5261',
  danger: '#FF4D5E',
  success: '#3DDC84',
  warn: '#FFC048',
  hairline: 'rgba(232, 236, 241, 0.08)',
  glass: 'rgba(22, 26, 34, 0.72)',
  glassBorder: 'rgba(255, 255, 255, 0.08)',
};

/** Registry — label + 3 swatches (primary / secondary / surface) for Settings. */
export const THEMES: Record<ThemeId, { label: string; swatch: [string, string, string]; colors: Partial<Palette> }> = {
  orange: {
    label: 'SIGNAL ORANGE',
    swatch: ['#FF6B00', '#00E5FF', '#111318'],
    colors: {},
  },
  cyan: {
    label: 'ELECTRIC CYAN',
    swatch: ['#00E5FF', '#FF6B00', '#0A141B'],
    colors: {
      bg: '#04080C',
      surface: '#0A141B',
      surfaceRaised: '#132734',
      accent: '#00E5FF',
      accentSoft: 'rgba(0, 229, 255, 0.16)',
      cyan: '#FF6B00',
      cyanSoft: 'rgba(255, 107, 0, 0.14)',
      hairline: 'rgba(0, 229, 255, 0.08)',
      glass: 'rgba(10, 20, 27, 0.72)',
      glassBorder: 'rgba(0, 229, 255, 0.10)',
    },
  },
  crimson: {
    label: 'CRIMSON PULSE',
    swatch: ['#FF2D55', '#FFB300', '#17101A'],
    colors: {
      bg: '#0A0507',
      surface: '#17101A',
      surfaceRaised: '#271B2E',
      accent: '#FF2D55',
      accentSoft: 'rgba(255, 45, 85, 0.16)',
      cyan: '#FFB300',
      cyanSoft: 'rgba(255, 179, 0, 0.14)',
      hairline: 'rgba(255, 45, 85, 0.08)',
      glass: 'rgba(23, 16, 26, 0.72)',
      glassBorder: 'rgba(255, 45, 85, 0.10)',
    },
  },
  emerald: {
    label: 'EMERALD GLOW',
    swatch: ['#22E58A', '#00E5FF', '#0A1712'],
    colors: {
      bg: '#04090A',
      surface: '#0A1712',
      surfaceRaised: '#123025',
      accent: '#22E58A',
      accentSoft: 'rgba(34, 229, 138, 0.16)',
      cyan: '#00E5FF',
      cyanSoft: 'rgba(0, 229, 255, 0.14)',
      hairline: 'rgba(34, 229, 138, 0.08)',
      glass: 'rgba(10, 23, 18, 0.72)',
      glassBorder: 'rgba(34, 229, 138, 0.10)',
    },
  },
  violet: {
    label: 'VIOLET FLUX',
    swatch: ['#A45BFF', '#00E5FF', '#120E1B'],
    colors: {
      bg: '#07050C',
      surface: '#120E1B',
      surfaceRaised: '#1F1830',
      accent: '#A45BFF',
      accentSoft: 'rgba(164, 91, 255, 0.16)',
      cyan: '#00E5FF',
      cyanSoft: 'rgba(0, 229, 255, 0.14)',
      hairline: 'rgba(164, 91, 255, 0.08)',
      glass: 'rgba(18, 14, 27, 0.72)',
      glassBorder: 'rgba(164, 91, 255, 0.10)',
    },
  },
  mono: {
    label: 'MONOCHROME',
    swatch: ['#F2F3F5', '#9AA0A6', '#101010'],
    colors: {
      bg: '#000000',
      surface: '#101010',
      surfaceRaised: '#1E1E1E',
      accent: '#F2F3F5',
      accentSoft: 'rgba(242, 243, 245, 0.14)',
      cyan: '#9AA0A6',
      cyanSoft: 'rgba(154, 160, 166, 0.14)',
      hairline: 'rgba(255, 255, 255, 0.08)',
      glass: 'rgba(16, 16, 16, 0.78)',
      glassBorder: 'rgba(255, 255, 255, 0.10)',
    },
  },
};

/**
 * Read the persisted theme synchronously at bundle boot — must run BEFORE any
 * screen module calls StyleSheet.create, which is why this file's only import
 * is react-native-mmkv.
 */
function bootThemeId(): ThemeId {
  try {
    const mmkv = createMMKV({ id: 'bt-player-settings' });
    const raw = mmkv.getString('bt-settings');
    if (raw) {
      const state = JSON.parse(raw)?.state;
      if (state && typeof state.theme === 'string' && state.theme in THEMES) {
        return state.theme as ThemeId;
      }
    }
  } catch {
    /* first boot / corrupt payload → default skin */
  }
  return 'orange';
}

export const bootTheme: ThemeId = bootThemeId();

/** The live palette. Static styles capture these strings at module load. */
export const colors: Palette = { ...base, ...THEMES[bootTheme].colors };

export const fonts = {
  mono: 'JetBrainsMono_600SemiBold',
  monoRegular: 'JetBrainsMono_400Regular',
  display: 'SpaceGrotesk_700Bold',
  body: 'Inter_400Regular',
  bodyMedium: 'Inter_500Medium',
  bodyBold: 'Inter_700Bold',
  monoAlt: 'SpaceMono_700Bold',
} as const;

export const radius = { sm: 6, md: 10, lg: 16, pill: 999 } as const;

export const spacing = (n: number) => n * 4;

export const hardware = {
  screw: 6,
  hairline: 1,
  glowAccent: '#FF6B0055',
  glowCyan: '#00E5FF44',
} as const;
