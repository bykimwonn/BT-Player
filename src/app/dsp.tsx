import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { EqBands } from '../components/EqBands';
import { RotaryKnob } from '../components/RotaryKnob';
import { useSettings, DEFAULT_EQ, type EQPresetId } from '../stores/settingsStore';
import { usePlayer } from '../stores/playerStore';
import { btPlayer, type OutputDevice } from '../native/btPlayer';
import { pushDspSettings } from '../hooks/useEngine';
import { effectiveEqGains } from '../services/audioEnhancement';
import { getCurrentOutputKind, kindFromEvent } from '../services/outputProfiles';
import { subscribeFft } from '../stores/fftStore';
import { colors, fonts, radius } from '../theme';

const PRESETS: { id: EQPresetId; label: string }[] = [
  { id: 'balanced', label: 'BALANCED + BASS' },
  { id: 'musungo', label: 'MUSUNGO SIGNATURE' },
  { id: 'amapiano', label: 'AMAPIANO / LOG DRUM' },
  { id: 'deepSub', label: 'DEEP SUB-BASS' },
  { id: 'vocalStudy', label: 'VOCAL & STUDY' },
  { id: 'nightCinema', label: 'NIGHT CINEMA' },
  { id: 'phoneSafe', label: 'PHONE SPEAKER SAFE' },
  { id: 'flat', label: 'FLAT REFERENCE' },
  { id: 'custom', label: 'CUSTOM' },
];

/** Pro DSP rack — 10-band EQ, three rotary knobs, limiter, presets. */
export default function DspScreen() {
  const router = useRouter();
  const s = useSettings();
  const [device, setDevice] = useState<OutputDevice | null>(null);
  const [eqRevision, setEqRevision] = useState(0);

  useEffect(() => {
    let alive = true;
    void btPlayer.getOutputDevice().then((output) => {
      if (alive) setDevice(output);
    }).catch(() => {});
    const subscription = btPlayer.onOutputDeviceChanged(setDevice);
    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!s.autoEqEnabled) return;
    let lastRefreshAt = 0;
    return subscribeFft(() => {
      const now = Date.now();
      if (now - lastRefreshAt < 250) return;
      lastRefreshAt = now;
      setEqRevision((revision) => revision + 1);
    });
  }, [s.autoEqEnabled]);

  // Keep the editable base curve separate from the curve actually sent to DSP.
  // The latter includes the detected output profile and live automatic EQ.
  const rawGains = s.activePreset === 'custom' ? s.customEq : DEFAULT_EQ[s.activePreset];
  const baseEqGains: number[] = Array.isArray(rawGains) && rawGains.length >= 10 ? rawGains : new Array(10).fill(0);
  const outputKind = device ? kindFromEvent(device) : getCurrentOutputKind();
  const appliedEqGains = useMemo(() => {
    void eqRevision;
    return effectiveEqGains(s, outputKind);
  }, [s, outputKind, eqRevision]);
  const outputProfileKey = (device?.name ?? '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  const outputProfile = s.deviceAudioProfiles[outputProfileKey];
  const effectiveBass = s.adaptiveSound
    ? Math.max(0, Math.min(100, s.subBass + (outputProfile?.bassOffset ?? 0)))
    : s.subBass;
  const effectiveWidth = s.adaptiveSound
    ? Math.max(0, Math.min(100, s.widener + (outputProfile?.widthOffset ?? 0)))
    : s.widener;
  const sessionId = usePlayer((p) => p.audioSessionId);

  const applyEq = (index: number, displayedGain: number) => {
    // EqBands displays the applied curve. Convert a drag back to the user's
    // underlying preset value so profile/auto-EQ deltas are not double-counted.
    const adjustment = appliedEqGains[index] - (baseEqGains[index] ?? 0);
    const baseGain = Math.max(-12, Math.min(12, displayedGain - adjustment));
    if (s.activePreset !== 'custom') {
      const base = [...baseEqGains];
      base[index] = baseGain;
      s.set('customEq', base);
      s.set('activePreset', 'custom');
    } else {
      s.setCustomBand(index, baseGain);
    }
    pushDspSettings();
  };

  const pickPreset = (id: EQPresetId) => {
    s.applyPreset(id);
    pushDspSettings();
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.headerTitle}>PRO DSP RACK</Text>
        <View style={styles.limiterPill}>
          <Text style={styles.limiterText}>LIMIT −1.0 dB</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* preset rail */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetRail}>
          {PRESETS.map((p) => (
            <Pressable
              key={p.id}
              style={[styles.preset, s.activePreset === p.id && styles.presetOn]}
              onPress={() => pickPreset(p.id)}
            >
              <Text style={[styles.presetText, s.activePreset === p.id && styles.presetTextOn]}>{p.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {device?.name && device.name !== 'Unknown output' ? (
          <View style={styles.deviceChip}>
            <Ionicons name={device.isBluetooth ? 'bluetooth' : 'volume-high-outline'} size={13} color={colors.cyan} />
            <Text style={styles.deviceText}>{device.name.toUpperCase()} · {device.isBluetooth ? 'BLUETOOTH' : 'ACTIVE OUTPUT'}</Text>
          </View>
        ) : null}

        {/* §1 preview mode: no audio session yet — attach happens on playback. */}
        {sessionId <= 0 ? (
          <View style={styles.previewBanner}>
            <Ionicons name="eye-outline" size={12} color={colors.cyan} />
            <Text style={styles.previewText}>PREVIEW MODE — BINDS TO AUDIO PATH ON PLAYBACK START</Text>
          </View>
        ) : null}

        {/* 10-band EQ */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <Text style={styles.panelTitle}>EQ USED NOW</Text>
            <Text style={styles.panelSub}>
              {PRESETS.find((preset) => preset.id === s.activePreset)?.label ?? 'CUSTOM'} · {outputKind.toUpperCase()} PROFILE{s.autoEqEnabled ? ' + LIVE AUTO-EQ' : ''}
            </Text>
            <Text style={styles.panelSub}>10 bands · 31 Hz … 16 kHz · ±12 dB · applied values shown</Text>
            <Text style={styles.panelSub}>
              {s.adaptiveSound ? `OUTPUT DSP · BASS ${Math.round(effectiveBass)}% · WIDTH ${Math.round(effectiveWidth)}%` : 'OUTPUT DSP · ADAPTIVE PROFILE OFF'}
            </Text>
          </View>
          <EqBands gains={appliedEqGains} onChange={applyEq} />
        </View>

        {/* knobs */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <Text style={styles.panelTitle}>HARDWARE KNOBS</Text>
            <Text style={styles.panelSub}>BassBoost · Virtualizer · LoudnessEnhancer</Text>
          </View>
          <View style={styles.knobRow}>
            <RotaryKnob
              label="SUB-BASS"
              value={s.subBass}
              onChange={(v) => {
                s.set('subBass', v);
                btPlayer.dspSetKnob('subBass', v);
              }}
              color={colors.accent}
            />
            <RotaryKnob
              label="3D WIDENER"
              value={s.widener}
              onChange={(v) => {
                s.set('widener', v);
                btPlayer.dspSetKnob('widener', v);
              }}
              color={colors.cyan}
            />
            <RotaryKnob
              label="PRE-AMP"
              value={s.preAmp}
              onChange={(v) => {
                s.set('preAmp', v);
                btPlayer.dspSetKnob('preAmp', v);
              }}
              color={colors.warn}
            />
          </View>
        </View>

        {/* dynamics */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <Text style={styles.panelTitle}>DYNAMICS</Text>
            <Text style={styles.panelSub}>Mandatory brickwall limiter, always armed</Text>
          </View>

          <View style={styles.dynRow}>
            <View style={styles.dynMeta}>
              <Text style={styles.dynLabel}>Limiter</Text>
              <Text style={styles.dynHint}>−1.0 dBFS · attack 1 ms · release 60 ms · ratio 20:1</Text>
            </View>
            <View style={styles.armed}>
              <Text style={styles.armedText}>ARMED</Text>
            </View>
          </View>

          <View style={styles.dynRow}>
            <View style={styles.dynMeta}>
              <Text style={styles.dynLabel}>Night Cinema MBC</Text>
              <Text style={styles.dynHint}>Multi-band compression + 2–4 kHz dialogue lift</Text>
            </View>
            <Switch
              value={s.nightCinema}
              onValueChange={(v) => {
                s.set('nightCinema', v);
                btPlayer.dspSetNightCinema(v);
              }}
              trackColor={{ true: colors.accent, false: colors.surfaceRaised }}
              thumbColor={colors.text}
            />
          </View>

          <View style={styles.dynRow}>
            <View style={styles.dynMeta}>
              <Text style={styles.dynLabel}>Phone Speaker Safe</Text>
              <Text style={styles.dynHint}>
                {device?.isBuiltinSpeaker ? 'Builtin speaker detected — shelf active' : 'Auto-activates on builtin speaker'}
              </Text>
            </View>
            <View style={[styles.dot, { backgroundColor: device?.isBuiltinSpeaker ? colors.warn : colors.textFaint }]} />
          </View>

          <View style={styles.limiterBar}>
            <View style={styles.limiterFill} />
            <Text style={styles.limiterMark}>−1.0</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerTitle: { flex: 1, fontFamily: fonts.mono, fontSize: 13, letterSpacing: 3, color: colors.cyan },
  limiterPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  limiterText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.accent },
  scroll: { paddingHorizontal: 14, paddingBottom: 40, gap: 12 },
  presetRail: { gap: 6, paddingVertical: 2 },
  preset: {
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  presetOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  presetText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.textDim },
  presetTextOn: { color: colors.accent },
  deviceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.cyanSoft,
    borderWidth: 1,
    borderColor: colors.cyan,
  },
  deviceText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.2, color: colors.cyan },
  previewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: 'rgba(0,229,255,0.07)',
    borderWidth: 1,
    borderColor: 'rgba(0,229,255,0.35)',
  },
  previewText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1.1, color: colors.cyan },
  panel: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    gap: 14,
  },
  panelHeader: { gap: 2 },
  panelTitle: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 2, color: colors.text },
  panelSub: { fontFamily: fonts.monoRegular, fontSize: 9.5, color: colors.textDim },
  knobRow: { flexDirection: 'row', justifyContent: 'space-evenly' },
  dynRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
    paddingBottom: 10,
  },
  dynMeta: { flex: 1 },
  dynLabel: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  dynHint: { fontFamily: fonts.monoRegular, fontSize: 9.5, color: colors.textDim, marginTop: 2 },
  armed: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(61, 220, 132, 0.14)',
    borderWidth: 1,
    borderColor: colors.success,
  },
  armedText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1.2, color: colors.success },
  dot: { width: 12, height: 12, borderRadius: 6 },
  limiterBar: {
    height: 26,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
    justifyContent: 'center',
    paddingHorizontal: 8,
    position: 'relative',
    overflow: 'hidden',
  },
  limiterFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: '86%',
    backgroundColor: colors.accentSoft,
    borderRightWidth: 2,
    borderRightColor: colors.accent,
  },
  limiterMark: { fontFamily: fonts.mono, fontSize: 9, color: colors.accent, letterSpacing: 1 },
});
