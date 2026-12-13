import React, { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, Fill, Group, Path, Shader, Skia, type SkPath } from '@shopify/react-native-skia';
import { useDerivedValue, useSharedValue, useFrameCallback } from 'react-native-reanimated';
import { DeviceMotion } from 'expo-sensors';
import { fftShared, BIN_COUNT, detectKick, getFft } from '../stores/fftStore';
import { useSettings } from '../stores/settingsStore';
import { colors } from '../theme';
import { discGlowEffect, ribbonFieldEffect } from './shaders';

type Scene = { disc: SkPath; ribbon: SkPath; terrain: SkPath; vu: SkPath };

const SEGMENTS = 64;

function avgRange(fft: Float32Array, from: number, to: number): number {
  let s = 0;
  let n = 0;
  for (let i = from; i < to && i < fft.length; i++) {
    s += fft[i];
    n++;
  }
  return n ? s / n / 255 : 0;
}

/**
 * Full-screen 3D Stage — kinetic disc (BPM-adaptive rotation, kick pulse),
 * FFT Z-displaced terrain mesh, mirrored centre ribbon, VU columns.
 * One Skia surface at 60 fps with optional gyro tilt.
 */
export function StageVisualizer({ active = true }: { active?: boolean }) {
  const terrainOn = useSettings((s) => s.stageTerrain);
  const gyroOn = useSettings((s) => s.stageGyroTilt);
  const mode = useSettings((s) => s.vizMode);
  // §4 visualizer modes — gate which layers composite each frame.
  const showDisc = mode === 'full' || mode === 'disc';
  const showRibbon = mode === 'full' || mode === 'ribbon';
  const showTerrain = terrainOn && (mode === 'full' || mode === 'terrain');
  const showVu = mode === 'full';

  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  const size = useSharedValue({ width: 1, height: 1 });
  const angle = useSharedValue(0);
  const pulse = useSharedValue(0);
  const time = useSharedValue(0);
  const rpm = useSharedValue(((33.333 / 60) * Math.PI * 2) / 1000); // rad/ms — 33⅓ RPM idle
  const tiltX = useSharedValue(0);
  const tiltY = useSharedValue(0);

  // — kicks → adaptive BPM → disc speed —
  useEffect(() => {
    if (!active) return;
    const kickTimes: number[] = [];
    let smoothedBpm = 0;
    const id = setInterval(() => {
      if (detectKick(getFft())) {
        const now = Date.now();
        const last = kickTimes[kickTimes.length - 1];
        if (!last || now - last > 250) kickTimes.push(now);
        if (kickTimes.length > 17) kickTimes.shift();
        if (kickTimes.length >= 6) {
          const intervals: number[] = [];
          for (let i = 1; i < kickTimes.length; i++) intervals.push(kickTimes[i] - kickTimes[i - 1]);
          intervals.sort((a, b) => a - b);
          const median = intervals[Math.floor(intervals.length / 2)];
          let bpm = 60000 / median;
          while (bpm < 70) bpm *= 2;
          while (bpm > 180) bpm /= 2;
          smoothedBpm = smoothedBpm === 0 ? bpm : smoothedBpm * 0.8 + bpm * 0.2;
          rpm.value = ((smoothedBpm / 60) * Math.PI * 2) / 60000;
        }
      }
    }, 60);
    return () => {
      clearInterval(id);
      rpm.value = (((33.333 / 60) * Math.PI * 2) / 1000);
    };
  }, [active, rpm]);

  // — gyro tilt —
  useEffect(() => {
    if (!gyroOn || !active) {
      tiltX.value = 0;
      tiltY.value = 0;
      return;
    }
    let sub: { remove: () => void } | null = null;
    let alive = true;
    (async () => {
      try {
        const ok = await DeviceMotion.isAvailableAsync();
        if (!ok || !alive) return;
        DeviceMotion.setUpdateInterval(40);
        sub = DeviceMotion.addListener((m) => {
          const gamma = m.rotation?.gamma ?? 0;
          const beta = m.rotation?.beta ?? 0;
          tiltX.value = Math.max(-1, Math.min(1, gamma / (Math.PI / 3)));
          tiltY.value = Math.max(-1, Math.min(1, (beta - Math.PI / 2) / (Math.PI / 4)));
        });
      } catch {
        /* no sensors — static stage */
      }
    })();
    return () => {
      alive = false;
      sub?.remove();
    };
  }, [gyroOn, active, tiltX, tiltY]);

  // — 60 fps loop: rotation, pulse decay, kick transient —
  useFrameCallback((frame) => {
    if (!activeRef.current) return;
    const dt = frame.timeSincePreviousFrame ?? 16;
    time.value += dt;
    angle.value += rpm.value * dt;
    pulse.value *= Math.pow(0.92, dt / 16);
    if (detectKick(fftShared.value)) pulse.value = 1;
  });

  const uniforms = useDerivedValue(() => {
    const fft = fftShared.value;
    return {
      u_resolution: [size.value.width, size.value.height],
      u_bass: avgRange(fft, 0, 6),
      u_mid: avgRange(fft, 12, 36),
      u_energy: avgRange(fft, 0, BIN_COUNT),
      u_time: time.value,
    };
  });

  const scene = useDerivedValue<Scene>(() => {
    const fft = fftShared.value;
    const w = size.value.width;
    const h = size.value.height;
    const a = angle.value;
    const p = pulse.value;
    const cx = w / 2;
    const cy = h * 0.4;
    const R = Math.min(w, h) * 0.26 * (1 + p * 0.05);

    // disc — rim, rings, 64 spectrum spokes
    const disc = Skia.PathBuilder.Make();
    disc.addCircle(cx, cy, R);
    disc.addCircle(cx, cy, R * 0.55);
    disc.addCircle(cx, cy, R * 0.2);
    for (let i = 0; i < SEGMENTS; i++) {
      const bin = fft[i] / 255;
      const base = a + (i / SEGMENTS) * Math.PI * 2;
      const r0 = R * 0.58;
      const r1 = r0 + bin * R * 0.48 + p * 4;
      disc.moveTo(cx + Math.cos(base) * r0, cy + Math.sin(base) * r0);
      disc.lineTo(cx + Math.cos(base) * r1, cy + Math.sin(base) * r1);
    }

    // ribbon — mirrored spectrum band
    const ribbon = Skia.PathBuilder.Make();
    const ribY = h * 0.74;
    const ribH = h * 0.1;
    const steps = 48;
    ribbon.moveTo(0, ribY);
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * w;
      const bin = fft[Math.min(BIN_COUNT - 1, Math.floor((i / steps) * BIN_COUNT))] / 255;
      const wob = Math.sin(i * 0.6 + time.value * 0.004) * ribH * 0.15;
      ribbon.lineTo(x, ribY - bin * ribH - wob);
    }
    for (let i = steps; i >= 0; i--) {
      const x = (i / steps) * w;
      const bin = fft[Math.min(BIN_COUNT - 1, Math.floor((i / steps) * BIN_COUNT))] / 255;
      const wob = Math.sin(i * 0.6 + time.value * 0.004) * ribH * 0.15;
      ribbon.lineTo(x, ribY + bin * ribH + wob);
    }
    ribbon.close();

    // terrain — perspective rows with FFT Z displacement
    const terrain = Skia.PathBuilder.Make();
    const rows = 14;
    const top = h * 0.52;
    const bottom = h * 0.98;
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1);
      const perspective = 0.25 + t * t * 0.75;
      const baseY = top + (bottom - top) * t;
      const cols = 32;
      for (let c = 0; c <= cols; c++) {
        const x = (c / cols) * w;
        const bin = fft[Math.min(BIN_COUNT - 1, Math.floor((c / cols) * BIN_COUNT))] / 255;
        const z = bin * 46 * perspective * (1 + p * 0.6);
        const y = baseY - z;
        if (c === 0) terrain.moveTo(x, y);
        else terrain.lineTo(x, y);
      }
    }

    // VU columns — 14 segments per side
    const vu = Skia.PathBuilder.Make();
    const segH = h * 0.03;
    const lit = Math.round(avgRange(fft, 0, BIN_COUNT) * 14);
    for (let s = 0; s < lit && s < 14; s++) {
      const y = h * 0.62 - s * segH;
      vu.addRect({ x: 14, y, width: 8, height: segH - 3 });
      vu.addRect({ x: w - 22, y, width: 8, height: segH - 3 });
    }

    return { disc: disc.build(), ribbon: ribbon.build(), terrain: terrain.build(), vu: vu.build() };
  });

  const discPath = useDerivedValue(() => scene.value.disc);
  const ribbonPath = useDerivedValue(() => scene.value.ribbon);
  const terrainPath = useDerivedValue(() => scene.value.terrain);
  const vuPath = useDerivedValue(() => scene.value.vu);

  const tiltTransform = useDerivedValue(() => [
    { translateX: tiltX.value * 18 },
    { translateY: tiltY.value * 12 },
    { rotate: `${tiltX.value * 3}deg` },
  ]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill} onSize={size}>
        <Fill color={colors.bg} />
        {showDisc && discGlowEffect ? (
          <Fill>
            <Shader source={discGlowEffect} uniforms={uniforms as never} />
          </Fill>
        ) : null}
        <Group transform={tiltTransform as never}>
          {showRibbon && ribbonFieldEffect ? (
            <Fill>
              <Shader source={ribbonFieldEffect} uniforms={uniforms as never} />
            </Fill>
          ) : null}
          {showTerrain ? (
            <Path path={terrainPath as never} style="stroke" strokeWidth={1.2} color={colors.cyan} opacity={0.3} />
          ) : null}
          {showRibbon ? (
            <>
              <Path path={ribbonPath as never} style="fill" color={colors.cyan} opacity={0.16} />
              <Path path={ribbonPath as never} style="stroke" strokeWidth={1.4} color={colors.cyan} opacity={0.9} />
            </>
          ) : null}
          {showDisc ? (
            <Path path={discPath as never} style="stroke" strokeWidth={1.6} color={colors.accent} opacity={0.95} />
          ) : null}
          {showVu ? (
            <Path path={vuPath as never} style="fill" color={colors.accent} opacity={0.85} />
          ) : null}
        </Group>
      </Canvas>
    </View>
  );
}
