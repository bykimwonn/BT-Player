import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, Circle, Fill, Path, Skia, type SkPath } from '@shopify/react-native-skia';
import { DeviceMotion } from 'expo-sensors';
import { BIN_COUNT, detectKick, getFft } from '../stores/fftStore';
import { useSettings } from '../stores/settingsStore';
import { colors } from '../theme';

/**
 * Stage — modern DISK visualizer (user-chosen direction: a disk, not waves).
 *
 * A centered record-style disk:
 *   · radial spectrum ticks around the rim (per-frame normalized, so bars
 *     always show real relative dynamics — no more saturated "orange wall")
 *   · a bass-breathing outer ring + kick flash
 *   · a slowly spinning groove arc (record rotation, speeds up with energy)
 *   · a glowing core with accent knob
 *
 * Every frame is built on the JS thread from the FFT ring buffer and handed
 * to Skia as plain paths — no shared values, no worklets, no frame callbacks
 * (the crash classes from earlier builds are structurally impossible here).
 */

const TICKS = 48;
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

/**
 * Radial spectrum ticks — each tick's length is relative to the CURRENT
 * loudest bin (floor-clamped so silence doesn't explode), which is what
 * gives the disk real, readable motion instead of a uniform wall.
 */
function buildTicks(cx: number, cy: number, R: number, fft: Float32Array): SkPath {
  let maxV = 0;
  for (let i = 0; i < BIN_COUNT; i++) maxV = Math.max(maxV, n(fft[i]));
  const norm = Math.max(70, maxV); // floor keeps quiet passages from exploding
  const r0 = R * 1.1;
  const p = Skia.PathBuilder.Make();
  for (let i = 0; i < TICKS; i++) {
    const a = -Math.PI / 2 + (i / TICKS) * Math.PI * 2;
    // Log-ish weighting across the 64 native bins (bass gets visual room).
    const idx = Math.floor(Math.pow(i / (TICKS - 1), 1.3) * (BIN_COUNT - 1));
    const v = Math.min(1, n(fft[idx]) / norm);
    const len = R * (0.08 + v * 0.5);
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    p.moveTo(cx + cos * r0, cy + sin * r0);
    p.lineTo(cx + cos * (r0 + len), cy + sin * (r0 + len));
  }
  return p.build();
}

/** Spinning groove arc — the "record turning" cue. */
function buildGroove(cx: number, cy: number, R: number, angleDeg: number): SkPath {
  const r = R * 0.82;
  const p = Skia.PathBuilder.Make();
  p.addArc({ x: cx - r, y: cy - r, width: r * 2, height: r * 2 }, angleDeg, 130);
  return p.build();
}

type Frame = {
  ticks: SkPath;
  groove: SkPath;
  cx: number;
  cy: number;
  R: number;
  bassRingR: number;
  coreGlowR: number;
  coreGlowO: number;
  kick: number;
  energy: number;
};

const EMPTY: Frame = {
  ticks: Skia.PathBuilder.Make().build(),
  groove: Skia.PathBuilder.Make().build(),
  cx: 0,
  cy: 0,
  R: 0,
  bassRingR: 0,
  coreGlowR: 0,
  coreGlowO: 0,
  kick: 0,
  energy: 0,
};

export function StageVisualizer({ active = true }: { active?: boolean }) {
  const gyroOn = useSettings((s) => s.stageGyroTilt);

  const [frame, setFrame] = useState<Frame>(EMPTY);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // — 30 fps JS render loop: build the disk frame from the FFT buffer —
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = 0;
    let pulseUntil = 0;
    let grooveAngle = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < FPS_INTERVAL) return;
      last = t;
      if (!activeRef.current) return;
      const fft = getFft();
      const w = n(sizeRef.current.width) || 1;
      const h = n(sizeRef.current.height) || 1;
      const R = Math.min(w, h) * 0.26;
      const cx = w / 2;
      const cy = h * 0.46;
      const bass = avgRange(fft, 0, 6);
      const energy = avgRange(fft, 0, BIN_COUNT);
      if (detectKick(fft)) pulseUntil = t + 160;
      const kick = t < pulseUntil ? 1 - (pulseUntil - t) / 160 : 0;
      grooveAngle = (grooveAngle + 1.6 + energy * 5 + kick * 8) % 360;
      setFrame({
        ticks: buildTicks(cx, cy, R, fft),
        groove: buildGroove(cx, cy, R, grooveAngle),
        cx,
        cy,
        R,
        bassRingR: R * (1.62 + bass * 0.16 + kick * 0.05),
        coreGlowR: R * (0.42 + bass * 0.14 + kick * 0.06),
        coreGlowO: 0.14 + bass * 0.3 + kick * 0.2,
        kick,
        energy,
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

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

  const { cx, cy, R } = frame;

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
          {/* ambient glow stack — breathes with the music */}
          <Circle cx={cx} cy={cy} r={R * 1.9} color={colors.accent} opacity={0.04 + frame.energy * 0.05} />
          <Circle cx={cx} cy={cy} r={R * 1.45} color={colors.accent} opacity={0.05 + frame.energy * 0.06} />
          {/* bass breathing ring */}
          <Circle
            cx={cx}
            cy={cy}
            r={frame.bassRingR}
            style="stroke"
            strokeWidth={2 + frame.energy * 3}
            color={colors.accent}
            opacity={0.5 + frame.energy * 0.3}
          />
          {/* kick flash — white ring bursts outward on the beat */}
          {frame.kick > 0 ? (
            <Circle
              cx={cx}
              cy={cy}
              r={frame.bassRingR + 4 + frame.kick * 14}
              style="stroke"
              strokeWidth={2}
              color={colors.text}
              opacity={frame.kick * 0.55}
            />
          ) : null}
          {/* radial spectrum ticks */}
          <Path
            path={frame.ticks}
            style="stroke"
            strokeWidth={3.5}
            strokeCap="round"
            color={colors.accent}
            opacity={0.92}
          />
          {/* spinning groove arc */}
          <Path
            path={frame.groove}
            style="stroke"
            strokeWidth={2}
            strokeCap="round"
            color={colors.text}
            opacity={0.45}
          />
          {/* disk core */}
          <Circle cx={cx} cy={cy} r={R * 0.52} color={colors.surface} />
          <Circle cx={cx} cy={cy} r={frame.coreGlowR} color={colors.accent} opacity={frame.coreGlowO} />
          <Circle cx={cx} cy={cy} r={R * 0.17} color={colors.accent} opacity={0.95} />
          <Circle cx={cx} cy={cy} r={R * 0.055} color={colors.text} opacity={0.9} />
        </Canvas>
      </View>
    </View>
  );
}
