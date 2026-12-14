import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, Fill, Group, Path, Skia, type SkPath } from '@shopify/react-native-skia';
import { DeviceMotion } from 'expo-sensors';
import { BIN_COUNT, detectKick, getFft } from '../stores/fftStore';
import { useSettings } from '../stores/settingsStore';
import { colors } from '../theme';

/**
 * Stage v2 — modern spectrum stage, zero Reanimated worklets.
 *
 * Every frame is built on the JS thread from the FFT ring buffer and handed
 * to Skia as plain paths. The old implementation ran path builders and kick
 * detection inside useFrameCallback/useDerivedValue on the UI runtime, which
 * crashed with "[Worklets] Tried to synchronously call a Remote Function",
 * and a string `rotate` in a Skia transform crashed with
 * "Value is a string, expected a number" (saveCTM). Neither is possible now:
 * no shared values, no derived values, no frame callbacks, and every number
 * is funnelled through `n()`.
 *
 * Layers by vizMode:
 *   full     → rounded spectrum bars + reflection + flowing glow ribbon
 *   disc     → pulsing concentric rings (bass/mid/treble energy) — replaces
 *              the old 3D spoke disc with a clean, modern ring pulse
 *   terrain  → horizontal line-grid displaced by the spectrum
 *   ribbon   → the flowing ribbon only
 */

const BAR_COUNT = 56;
const FPS_INTERVAL = 1000 / 30;

/** Coerce anything from persisted state / events into a finite number. */
function n(v: unknown): number {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

function avgRange(fft: Float32Array, from: number, to: number): number {
  let s = 0;
  let cnt = 0;
  const hi = Math.min(to, fft.length);
  for (let i = from; i < hi; i++) {
    s += n(fft[i]);
    cnt++;
  }
  return cnt ? s / cnt / 255 : 0;
}

/** Smoothed spectrum curve as a filled + stroked ribbon path. */
function buildRibbon(w: number, h: number, fft: Float32Array, t: number, energy: number): SkPath {
  const ribY = h * 0.46;
  const ribH = h * 0.13 * (0.75 + energy * 0.5);
  const steps = 48;
  const p = Skia.PathBuilder.Make();
  p.moveTo(0, ribY);
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const bin = n(fft[Math.min(BIN_COUNT - 1, Math.floor(u * BIN_COUNT))]) / 255;
    const wob = Math.sin(u * 9 + t * 0.0032) * ribH * 0.22;
    p.lineTo(u * w, ribY - bin * ribH - wob);
  }
  for (let i = steps; i >= 0; i--) {
    const u = i / steps;
    const bin = n(fft[Math.min(BIN_COUNT - 1, Math.floor(u * BIN_COUNT))]) / 255;
    const wob = Math.sin(u * 9 + t * 0.0032) * ribH * 0.22;
    p.lineTo(u * w, ribY + bin * ribH + wob);
  }
  p.close();
  return p.build();
}

/** Rounded-top spectrum bars along the bottom, plus a soft reflection. */
function buildBars(w: number, h: number, fft: Float32Array, pulse: number): SkPath {
  const p = Skia.PathBuilder.Make();
  const bottom = h * 0.985;
  const maxH = h * 0.42 * (1 + pulse * 0.08);
  const slot = w / BAR_COUNT;
  const bw = slot * 0.62;
  const r = Math.min(bw / 2, 6);
  for (let i = 0; i < BAR_COUNT; i++) {
    const u = i / BAR_COUNT;
    // Log-ish weighting: bass bins get visual room, highs stay readable.
    const idx = Math.floor(Math.pow(u, 1.35) * (BIN_COUNT - 1));
    const v = Math.min(1, n(fft[idx]) / 255);
    const bh = Math.max(3, v * maxH);
    const x = i * slot + (slot - bw) / 2;
    const y = bottom - bh;
    // Rounded-top bar: rect body + semicircle cap.
    p.addRect({ x, y: y + r, width: bw, height: Math.max(1, bh - r) });
    p.addCircle(x + bw / 2, y + r, r);
    // Reflection (faint, half height).
    const rh = bh * 0.35;
    p.addRect({ x, y: bottom + 4, width: bw, height: rh });
  }
  return p.build();
}

/** Perspective line-grid displaced upward by the spectrum (terrain mode). */
function buildGrid(w: number, h: number, fft: Float32Array, pulse: number): SkPath {
  const p = Skia.PathBuilder.Make();
  const rows = 12;
  const top = h * 0.30;
  const bottom = h * 0.96;
  for (let r = 0; r < rows; r++) {
    const u = r / (rows - 1);
    const perspective = 0.3 + u * u * 0.7;
    const baseY = top + (bottom - top) * u;
    const cols = 32;
    p.moveTo(0, baseY);
    for (let c = 0; c <= cols; c++) {
      const x = (c / cols) * w;
      const bin = n(fft[Math.min(BIN_COUNT - 1, Math.floor((c / cols) * BIN_COUNT))]) / 255;
      const y = baseY - bin * 52 * perspective * (1 + pulse * 0.5);
      p.lineTo(x, y);
    }
  }
  return p.build();
}

/** Concentric pulsing rings — modern replacement for the old 3D disc. */
function buildRings(w: number, h: number, bass: number, mid: number, treble: number): SkPath {
  const p = Skia.PathBuilder.Make();
  const cx = w / 2;
  const cy = h * 0.44;
  const R = Math.min(w, h) * 0.2;
  p.addCircle(cx, cy, R * (0.55 + bass * 0.35));
  p.addCircle(cx, cy, R * (0.95 + mid * 0.3));
  p.addCircle(cx, cy, R * (1.35 + treble * 0.25));
  p.addCircle(cx, cy, R * 1.75);
  return p.build();
}

type Frame = {
  bars: SkPath;
  ribbon: SkPath;
  grid: SkPath;
  rings: SkPath;
  energy: number;
  bass: number;
  pulse: number;
};

const EMPTY: Frame = {
  bars: Skia.PathBuilder.Make().build(),
  ribbon: Skia.PathBuilder.Make().build(),
  grid: Skia.PathBuilder.Make().build(),
  rings: Skia.PathBuilder.Make().build(),
  energy: 0,
  bass: 0,
  pulse: 0,
};

export function StageVisualizer({ active = true }: { active?: boolean }) {
  const terrainOn = useSettings((s) => s.stageTerrain);
  const gyroOn = useSettings((s) => s.stageGyroTilt);
  const mode = useSettings((s) => s.vizMode);
  const showBars = mode === 'full';
  const showRibbon = mode === 'full' || mode === 'ribbon';
  const showGrid = terrainOn && (mode === 'full' || mode === 'terrain');
  const showRings = mode === 'disc';

  const [frame, setFrame] = useState<Frame>(EMPTY);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // — 30 fps JS render loop: build paths from the FFT ring buffer —
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = 0;
    let pulseUntil = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < FPS_INTERVAL) return;
      last = t;
      if (!activeRef.current) return;
      const fft = getFft();
      const w = n(sizeRef.current.width) || 1;
      const h = n(sizeRef.current.height) || 1;
      const bass = avgRange(fft, 0, 6);
      const mid = avgRange(fft, 12, 36);
      const energy = avgRange(fft, 0, BIN_COUNT);
      if (detectKick(fft)) pulseUntil = t + 140;
      const pulseNow = t < pulseUntil ? 1 - (pulseUntil - t) / 140 : 0;
      setFrame({
        bars: showBars ? buildBars(w, h, fft, pulseNow) : EMPTY.bars,
        ribbon: showRibbon ? buildRibbon(w, h, fft, t, energy) : EMPTY.ribbon,
        grid: showGrid ? buildGrid(w, h, fft, pulseNow) : EMPTY.grid,
        rings: showRings ? buildRings(w, h, bass, mid, energy) : EMPTY.rings,
        energy,
        bass,
        pulse: pulseNow,
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, showBars, showRibbon, showGrid, showRings]);

  // — layout size (numbers only) —
  const sizeRef = useRef({ width: 1, height: 1 });
  const onLayout = (e: { nativeEvent: { layout: { width: number; height: number } } }) => {
    const w = n(e.nativeEvent.layout.width);
    const h = n(e.nativeEvent.layout.height);
    if (w > 0 && h > 0) sizeRef.current = { width: w, height: h };
  };

  // — gyro tilt → plain RN view transform (RN accepts rotate strings; Skia does not) —
  useEffect(() => {
    if (!gyroOn || !active) {
      setTilt({ x: 0, y: 0 });
      return;
    }
    let sub: { remove: () => void } | null = null;
    let alive = true;
    (async () => {
      try {
        const ok = await DeviceMotion.isAvailableAsync();
        if (!ok || !alive) return;
        DeviceMotion.setUpdateInterval(80);
        sub = DeviceMotion.addListener((m) => {
          const gamma = n(m.rotation?.gamma);
          const beta = n(m.rotation?.beta);
          setTilt({
            x: Math.max(-8, Math.min(8, (gamma / (Math.PI / 3)) * 8)),
            y: Math.max(-6, Math.min(6, ((beta - Math.PI / 2) / (Math.PI / 4)) * 6)),
          });
        });
      } catch {
        /* no sensors — static stage */
      }
    })();
    return () => {
      alive = false;
      sub?.remove();
    };
  }, [gyroOn, active]);

  const glowOpacity = Math.min(0.5, 0.12 + frame.energy * 0.6 + frame.pulse * 0.15);

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      onLayout={onLayout}
    >
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            transform: [
              { perspective: 900 },
              { rotateY: `${tilt.x}deg` },
              { rotateX: `${tilt.y}deg` },
            ],
          },
        ]}
      >
        <Canvas style={StyleSheet.absoluteFill}>
          <Fill color={colors.bg} />
          {/* soft accent glow behind the active layers */}
          <Path
            path={frame.ribbon}
            style="fill"
            color={colors.accent}
            opacity={glowOpacity * 0.35}
          />
          {showGrid ? (
            <Path path={frame.grid} style="stroke" strokeWidth={1.2} color={colors.cyan} opacity={0.35} />
          ) : null}
          {showRings ? (
            <Group>
              <Path path={frame.rings} style="stroke" strokeWidth={5} color={colors.accent} opacity={0.14} />
              <Path path={frame.rings} style="stroke" strokeWidth={1.8} color={colors.accent} opacity={0.9} />
            </Group>
          ) : null}
          {showBars ? (
            <Group>
              <Path path={frame.bars} style="fill" color={colors.accent} opacity={0.16} />
              <Path path={frame.bars} style="fill" color={colors.accent} opacity={0.85} />
            </Group>
          ) : null}
          {showRibbon ? (
            <Group>
              <Path path={frame.ribbon} style="stroke" strokeWidth={5} color={colors.cyan} opacity={0.14} />
              <Path path={frame.ribbon} style="stroke" strokeWidth={1.8} color={colors.cyan} opacity={0.9} />
            </Group>
          ) : null}
        </Canvas>
      </View>
    </View>
  );
}
