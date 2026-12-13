import { Skia } from '@shopify/react-native-skia';

/** Radial glow behind the kinetic disc — bass pushes the bloom. */
export const DISC_GLOW = `
uniform float2 u_resolution;
uniform float u_bass;
uniform float u_energy;
uniform float u_time;

half4 main(float2 coord) {
  float2 uv = coord / u_resolution;
  float2 c = uv - float2(0.5, 0.5);
  float d = length(c);
  float breathe = 0.9 + 0.1 * sin(u_time * 0.002);
  float glow = exp(-d * 5.5) * (0.28 + u_bass * 0.72) * breathe;
  float ring = smoothstep(0.025, 0.0, abs(d - 0.30 - u_bass * 0.06)) * (0.5 + u_energy);
  float3 orange = float3(1.0, 0.42, 0.0);
  float3 cyan = float3(0.0, 0.9, 1.0);
  float3 col = orange * glow + cyan * ring * 0.85;
  return half4(col, 1.0);
}
`;

/** Scanline grid that ripples with the mid spectrum (ribbon backdrop). */
export const RIBBON_FIELD = `
uniform float2 u_resolution;
uniform float u_mid;
uniform float u_time;

half4 main(float2 coord) {
  float2 uv = coord / u_resolution;
  float wave = sin(uv.x * 24.0 + u_time * 0.004) * 0.5 + 0.5;
  float band = smoothstep(0.70, 0.74, uv.y) * (1.0 - smoothstep(0.74, 0.78, uv.y));
  float lines = step(0.94, fract(uv.y * 40.0 + u_time * 0.001));
  float a = (band * (0.25 + u_mid * 0.75) + lines * u_mid * 0.20) * wave;
  float3 cyan = float3(0.0, 0.9, 1.0);
  return half4(cyan * a, a * 0.8);
}
`;

export const discGlowEffect = Skia.RuntimeEffect.Make(DISC_GLOW);
export const ribbonFieldEffect = Skia.RuntimeEffect.Make(RIBBON_FIELD);

if (!discGlowEffect) console.warn('[Skia] DISC_GLOW failed to compile');
if (!ribbonFieldEffect) console.warn('[Skia] RIBBON_FIELD failed to compile');
