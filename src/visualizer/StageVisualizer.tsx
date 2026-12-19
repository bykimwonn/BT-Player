import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, Circle, Fill, Path, Skia, type SkPath } from '@shopify/react-native-skia';
import { DeviceMotion } from 'expo-sensors';
import { BIN_COUNT, detectKick, getFft } from '../stores/fftStore';
import { useSettings } from '../stores/settingsStore';
import { colors } from '../theme';

const TICK_COUNT = 56;
const FRAME_INTERVAL_MS = 1000 / 24;
const EMPTY_PATH = Skia.PathBuilder.Make().build();

function finite(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function average(fft: Float32Array, from: number, to: number): number {
  let sum = 0;
  let count = 0;
  for (let i = from; i < Math.min(to, fft.length); i++) {
    sum += Math.max(0, Math.min(255, finite(fft[i]))) / 255;
    count++;
  }
  return count ? sum / count : 0;
}

/** Build the two radial spectrum layers; all coordinates are finite and bounded. */
function buildSpectrum(cx: number, cy: number, radius: number, fft: Float32Array) {
  let maximum = 0;
  for (let i = 0; i < Math.min(BIN_COUNT, fft.length); i++) {
    maximum = Math.max(maximum, finite(fft[i]));
  }
  const scale = Math.max(64, maximum);
  const bass = Skia.PathBuilder.Make();
  const high = Skia.PathBuilder.Make();

  for (let i = 0; i < TICK_COUNT; i++) {
    const angle = -Math.PI / 2 + (i / TICK_COUNT) * Math.PI * 2;
    const bin = Math.floor(Math.pow(i / (TICK_COUNT - 1), 1.22) * (BIN_COUNT - 1));
    const level = Math.max(0, Math.min(1, finite(fft[bin]) / scale));
    const inner = radius * 1.08;
    const length = radius * (0.045 + level * 0.34);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const path = bin < 18 ? bass : high;
    path.moveTo(cx + cos * inner, cy + sin * inner);
    path.lineTo(cx + cos * (inner + length), cy + sin * (inner + length));
  }

  return { bass: bass.build(), high: high.build() };
}

function buildArc(cx: number, cy: number, radius: number, start: number): SkPath {
  const path = Skia.PathBuilder.Make();
  const r = radius * 0.91;
  path.addArc({ x: cx - r, y: cy - r, width: r * 2, height: r * 2 }, start, 78);
  return path.build();
}

type Frame = {
  cx: number;
  cy: number;
  radius: number;
  bassSpectrum: SkPath;
  highSpectrum: SkPath;
  grooveArc: SkPath;
  bass: number;
  energy: number;
  kick: number;
};

const EMPTY_FRAME: Frame = {
  cx: 0,
  cy: 0,
  radius: 0,
  bassSpectrum: EMPTY_PATH,
  highSpectrum: EMPTY_PATH,
  grooveArc: EMPTY_PATH,
  bass: 0,
  energy: 0,
  kick: 0,
};

/**
 * Stable Skia-only vinyl stage. The Canvas is never wrapped in a 3D-transformed
 * native view (which can be clipped or disappear on some Android GPUs). Motion
 * changes only the artwork's focal point; spectrum paths are safely bounded.
 */
export function StageVisualizer({ active = true }: { active?: boolean }) {
  const gyroOn = useSettings((settings) => settings.stageGyroTilt);
  const [frame, setFrame] = useState<Frame>(EMPTY_FRAME);
  const sizeRef = useRef({ width: 0, height: 0 });
  const tiltRef = useRef({ x: 0, y: 0 });
  const activeRef = useRef(active);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let previousFrameAt = 0;
    let pulseUntil = 0;
    let rotation = 0;

    const draw = (timestamp: number) => {
      raf = requestAnimationFrame(draw);
      if (!activeRef.current || timestamp - previousFrameAt < FRAME_INTERVAL_MS) return;
      previousFrameAt = timestamp;

      const { width, height } = sizeRef.current;
      if (!(width > 0 && height > 0)) return;

      try {
        const fft = getFft();
        const radius = Math.min(width, height) * 0.275;
        if (!Number.isFinite(radius) || radius < 1) return;

        // Gyro produces only a small parallax; it never rotates the Canvas view.
        const cx = width * (0.5 + tiltRef.current.x * 0.0015);
        const cy = height * (0.465 + tiltRef.current.y * 0.0012);
        const bass = average(fft, 0, 7);
        const energy = average(fft, 0, BIN_COUNT);
        if (detectKick(fft)) pulseUntil = timestamp + 180;
        const kick = timestamp < pulseUntil ? 1 - (pulseUntil - timestamp) / 180 : 0;
        rotation = (rotation + 0.9 + energy * 3.2 + kick * 4.5) % 360;
        const spectrum = buildSpectrum(cx, cy, radius, fft);

        setFrame({
          cx,
          cy,
          radius,
          bassSpectrum: spectrum.bass,
          highSpectrum: spectrum.high,
          grooveArc: buildArc(cx, cy, radius, rotation),
          bass,
          energy,
          kick,
        });
      } catch {
        // A malformed sensor/FFT frame should skip one draw, not blank Stage.
      }
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  useEffect(() => {
    if (!gyroOn || !active) {
      tiltRef.current = { x: 0, y: 0 };
      return;
    }

    let subscription: { remove: () => void } | null = null;
    let mounted = true;
    void (async () => {
      try {
        if (!(await DeviceMotion.isAvailableAsync()) || !mounted) return;
        DeviceMotion.setUpdateInterval(120);
        subscription = DeviceMotion.addListener((motion) => {
          const gamma = finite(motion.rotation?.gamma);
          const beta = finite(motion.rotation?.beta);
          tiltRef.current = {
            x: Math.max(-8, Math.min(8, (gamma / (Math.PI / 3)) * 8)),
            y: Math.max(-6, Math.min(6, ((beta - Math.PI / 2) / (Math.PI / 4)) * 6)),
          };
        });
      } catch {
        // Gyroscope is optional; the artwork remains static without it.
      }
    })();

    return () => {
      mounted = false;
      subscription?.remove();
    };
  }, [gyroOn, active]);

  const { cx, cy, radius } = frame;
  const outerPulseRadius = radius * (1.055 + frame.bass * 0.04 + frame.kick * 0.06);
  const glowOpacity = Math.min(0.17, 0.035 + frame.energy * 0.09 + frame.kick * 0.035);

  return (
    <View style={styles.fill} pointerEvents="none" onLayout={(event) => {
      const { width, height } = event.nativeEvent.layout;
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        sizeRef.current = { width, height };
      }
    }}>
      <Canvas style={styles.fill}>
        <Fill color={colors.bg} />
        {radius > 0 ? (
          <>
            {/* Soft ambient halo, bass ring and beat response. */}
            <Circle cx={cx} cy={cy} r={radius * 1.72} color={colors.accent} opacity={glowOpacity * 0.45} />
            <Circle cx={cx} cy={cy} r={radius * 1.34} color={colors.cyan} opacity={glowOpacity * 0.32} />
            <Circle
              cx={cx}
              cy={cy}
              r={outerPulseRadius}
              style="stroke"
              strokeWidth={1.5 + frame.energy * 2}
              color={colors.accent}
              opacity={0.38 + frame.energy * 0.28}
            />
            {frame.kick > 0 ? (
              <Circle
                cx={cx}
                cy={cy}
                r={outerPulseRadius + 5 + frame.kick * 11}
                style="stroke"
                strokeWidth={1.6}
                color={colors.text}
                opacity={frame.kick * 0.48}
              />
            ) : null}

            {/* Vinyl body and fine concentric grooves. */}
            <Circle cx={cx} cy={cy} r={radius} color="#0B0E13" />
            <Circle cx={cx} cy={cy} r={radius * 0.985} style="stroke" strokeWidth={1} color={colors.text} opacity={0.18} />
            <Circle cx={cx} cy={cy} r={radius * 0.94} style="stroke" strokeWidth={1} color={colors.text} opacity={0.12} />
            <Circle cx={cx} cy={cy} r={radius * 0.89} style="stroke" strokeWidth={1} color={colors.text} opacity={0.095} />
            <Circle cx={cx} cy={cy} r={radius * 0.83} style="stroke" strokeWidth={1} color={colors.text} opacity={0.08} />
            <Circle cx={cx} cy={cy} r={radius * 0.76} style="stroke" strokeWidth={1} color={colors.text} opacity={0.07} />
            <Circle cx={cx} cy={cy} r={radius * 0.68} style="stroke" strokeWidth={1} color={colors.text} opacity={0.06} />
            <Path path={frame.grooveArc} style="stroke" strokeWidth={3} strokeCap="round" color={colors.accent} opacity={0.82} />

            {/* Radial spectrum outside the record: bass and high bands have distinct tones. */}
            <Path path={frame.bassSpectrum} style="stroke" strokeWidth={3.2} strokeCap="round" color={colors.accent} opacity={0.94} />
            <Path path={frame.highSpectrum} style="stroke" strokeWidth={2.4} strokeCap="round" color={colors.cyan} opacity={0.88} />

            {/* Modern two-tone label, bevel ring, spindle and center highlight. */}
            <Circle cx={cx} cy={cy} r={radius * 0.47} color={colors.surface} />
            <Circle cx={cx} cy={cy} r={radius * 0.44} style="stroke" strokeWidth={1} color={colors.text} opacity={0.25} />
            <Circle cx={cx} cy={cy} r={radius * 0.37} color={colors.accent} opacity={0.12 + frame.bass * 0.08} />
            <Circle cx={cx} cy={cy} r={radius * 0.29} style="stroke" strokeWidth={1.5} color={colors.accent} opacity={0.78} />
            <Circle cx={cx} cy={cy} r={radius * 0.19} color={colors.accent} opacity={0.9} />
            <Circle cx={cx} cy={cy} r={radius * 0.075} color={colors.surface} opacity={0.95} />
            <Circle cx={cx} cy={cy} r={radius * 0.026} color={colors.text} opacity={0.9} />
          </>
        ) : null}
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 } });
