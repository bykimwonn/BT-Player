/**
 * Tactile Cyber-Hardware design language.
 * Palette and type ramps are fixed by the master spec.
 */
export const colors = {
  bg: '#07080A',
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
  glass: 'rgba(17, 19, 24, 0.72)',
  glassBorder: 'rgba(232, 236, 241, 0.10)',
} as const;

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
