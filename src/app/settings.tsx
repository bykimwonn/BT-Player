import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { colors, fonts, radius, THEMES, type ThemeId } from '../theme';
import { useSettings, EQ_LABELS } from '../stores/settingsStore';
import { btPlayer, type AntiKillStatus } from '../native/btPlayer';
import { clearWaveformCache } from '../services/waveformCache';
import { AuthWebView } from '../components/AuthWebView';

const Section = ({ title, icon, children }: { title: string; icon: keyof typeof Ionicons.glyphMap; children: React.ReactNode }) => (
  <View style={styles.section}>
    <View style={styles.sectionHeader}>
      <Ionicons name={icon} size={14} color={colors.accent} />
      <Text style={styles.sectionTitle}>{title}</Text>
    </View>
    <View style={styles.sectionBody}>{children}</View>
  </View>
);

const Row = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <View style={styles.row}>
    <View style={styles.rowMeta}>
      <Text style={styles.rowLabel}>{label}</Text>
      {hint ? <Text style={styles.rowHint}>{hint}</Text> : null}
    </View>
    {children}
  </View>
);

const Stepper = ({ value, onChange, suffix = '', step = 1, min, max }: { value: number; onChange: (v: number) => void; suffix?: string; step?: number; min: number; max: number }) => (
  <View style={styles.stepper}>
    <Pressable style={styles.stepBtn} onPress={() => onChange(Math.max(min, value - step))}>
      <Text style={styles.stepBtnText}>−</Text>
    </Pressable>
    <Text style={styles.stepValue}>
      {value}
      {suffix}
    </Text>
    <Pressable style={styles.stepBtn} onPress={() => onChange(Math.min(max, value + step))}>
      <Text style={styles.stepBtnText}>+</Text>
    </Pressable>
  </View>
);


/** Settings — six categorized sections including the Anti-Kill Center. */
export default function SettingsScreen() {
  const router = useRouter();
  const s = useSettings();
  const [antiKill, setAntiKill] = useState<AntiKillStatus | null>(null);
  const [cacheCleared, setCacheCleared] = useState(false);
  const [authService, setAuthService] = useState<'youtube' | null>(null);
  const [session, setSession] = useState<{ youtube: boolean }>({ youtube: false });

  const refreshSessions = useCallback(async () => {
    try {
      await btPlayer.webSessionInit();
      const st = await btPlayer.webSessionStatus();
      setSession({ youtube: !!st?.youtube });
      const set = useSettings.getState().set;
      set('youtubeConnected', !!st?.youtube);
    } catch {
      /* keep last known state */
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const refreshAntiKill = useCallback(async () => {
    try {
      setAntiKill(await btPlayer.getAntiKillStatus());
    } catch {
      setAntiKill(null);
    }
  }, []);

  useEffect(() => {
    void refreshAntiKill();
  }, [refreshAntiKill]);

  const statusDot = (ok: boolean | undefined) =>
    ok === undefined ? colors.textFaint : ok ? colors.success : colors.danger;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.back}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.headerTitle}>SETTINGS</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* 1 — Playback & Audio */}
        <Section title="PLAYBACK & AUDIO" icon="play-circle-outline">
          <Row label="Crossfade" hint="Equal-power fade across the gapless boundary">
            <Stepper value={s.crossfadeSeconds} onChange={(v) => { s.set('crossfadeSeconds', v); btPlayer.setCrossfadeSeconds(v); }} suffix="s" min={0} max={12} />
          </Row>
          <Row label="Gapless playback">
            <Switch
              value={s.gaplessEnabled}
              onValueChange={(v) => s.set('gaplessEnabled', v)}
              trackColor={{ true: colors.accent, false: colors.surfaceRaised }}
              thumbColor={colors.text}
            />
          </Row>
          <Row label="Adaptive sound" hint="Auto-tune bass & width for speaker / Bluetooth / wired">
            <Switch
              value={s.adaptiveSound}
              onValueChange={(v) => s.set('adaptiveSound', v)}
              trackColor={{ true: colors.accent, false: colors.surfaceRaised }}
              thumbColor={colors.text}
            />
          </Row>
          <Row label="Default sleep timer" hint="0 = off">
            <Stepper value={s.defaultSleepMinutes} onChange={(v) => s.set('defaultSleepMinutes', v)} suffix="m" step={5} min={0} max={180} />
          </Row>
          <Row label="Automatic ear protection" hint="After 45 min at 80%+ app volume, warn; after 60 min, lower by 10%">
            <Switch value={s.hearingProtectionEnabled} onValueChange={(v) => s.set('hearingProtectionEnabled', v)} trackColor={{ true: colors.accent, false: colors.surfaceRaised }} thumbColor={colors.text} />
          </Row>
          {s.hearingProtectionEnabled && <Row label="Automatically reduce volume" hint="Gradual 10% reductions, at most four per listening run">
            <Switch value={s.hearingAutoReduceEnabled} onValueChange={(v) => s.set('hearingAutoReduceEnabled', v)} trackColor={{ true: colors.accent, false: colors.surfaceRaised }} thumbColor={colors.text} />
          </Row>}
          <Row label="High-volume listening this week" hint={`${Math.round(s.hearingExposureMinutes)} tracked minutes at 80%+ app volume; not a dB dose measurement`}>
            <Text style={styles.stepValue}>Info</Text>
          </Row>
          <Row label="Ear protection ceiling" hint="Software cap for app volume only; not a calibrated dB safety guarantee">
            <Switch value={s.hearingProtectionEnabled} onValueChange={(v) => s.set('hearingProtectionEnabled', v)} trackColor={{ true: colors.accent, false: colors.surfaceRaised }} thumbColor={colors.text} />
          </Row>
          {s.hearingProtectionEnabled && <Row label="Maximum app volume" hint="Caps BT Player volume; device buttons and headset controls may differ">
            <Stepper value={s.hearingProtectionLimitPercent} onChange={(v) => s.set('hearingProtectionLimitPercent', v)} suffix="%" step={5} min={40} max={100} />
          </Row>}
          <Row label="Automatic loudness" hint="Levels loud tracks down gently; does not boost quiet tracks">
            <Switch value={s.autoLoudnessEnabled} onValueChange={(v) => s.set('autoLoudnessEnabled', v)} trackColor={{ true: colors.accent, false: colors.surfaceRaised }} thumbColor={colors.text} />
          </Row>
          <Row label="Automatic EQ" hint="Subtle live correction layered over the selected EQ preset">
            <Switch value={s.autoEqEnabled} onValueChange={(v) => s.set('autoEqEnabled', v)} trackColor={{ true: colors.accent, false: colors.surfaceRaised }} thumbColor={colors.text} />
          </Row>
          {s.autoEqEnabled && <Row label="Auto EQ strength">
            <Stepper value={s.autoEqStrength} onChange={(v) => s.set('autoEqStrength', v)} suffix="%" step={10} min={0} max={100} />
          </Row>}
          <Row label="Volume" hint="100–150% uses the LoudnessEnhancer stage">
            <Stepper
              value={s.volumePercent}
              onChange={(v) => {
                s.set('volumePercent', v);
                btPlayer.setVolume(Math.min(v, s.hearingProtectionEnabled ? s.hearingProtectionLimitPercent : 150));
              }}
              suffix="%"
              step={5}
              min={0}
              max={150}
            />
          </Row>
        </Section>

        {/* 2 — Library & Gatekeeper */}
        <Section title="LIBRARY & GATEKEEPER" icon="filter-outline">
          <Row label="Minimum duration" hint="Tracks shorter than this are excluded">
            <Stepper value={s.minDurationSec} onChange={(v) => s.set('minDurationSec', v)} suffix="s" step={5} min={0} max={300} />
          </Row>
          {(
            [
              ['excludeWhatsApp', 'Exclude WhatsApp audio'],
              ['excludeCallRecordings', 'Exclude call recordings'],
              ['excludeStatus', 'Exclude status / PTT clips'],
              ['autoScanOnLaunch', 'Auto-scan on launch'],
            ] as const
          ).map(([key, label]) => (
            <Row key={key} label={label}>
              <Switch
                value={s[key]}
                onValueChange={(v) => s.set(key, v)}
                trackColor={{ true: colors.accent, false: colors.surfaceRaised }}
                thumbColor={colors.text}
              />
            </Row>
          ))}
        </Section>

        {/* 3 — Anti-Kill Center */}
        <Section title="ANTI-KILL CENTER" icon="shield-checkmark-outline">
          <Row label="Battery optimization ignored" hint="Required for background playback">
            <View style={[styles.dot, { backgroundColor: statusDot(antiKill?.batteryOptimizationIgnored) }]} />
          </Row>
          <Row label="Notifications enabled" hint="Media controls need the notification">
            <View style={[styles.dot, { backgroundColor: statusDot(antiKill?.notificationsEnabled) }]} />
          </Row>
          <Row label="Autostart (HyperOS / MIUI)" hint={`status: ${antiKill?.autostartStatus ?? '…'}`}>
            <View
              style={[
                styles.dot,
                {
                  backgroundColor:
                    antiKill?.autostartStatus === 'granted'
                      ? colors.success
                      : antiKill?.autostartStatus === 'denied'
                        ? colors.danger
                        : colors.textFaint,
                },
              ]}
            />
          </Row>
          <View style={styles.fixRow}>
            <Pressable style={styles.fixBtn} onPress={() => btPlayer.openBatteryOptimizationSettings()}>
              <Text style={styles.fixText}>FIX BATTERY</Text>
            </Pressable>
            <Pressable style={styles.fixBtn} onPress={() => btPlayer.openNotificationSettings()}>
              <Text style={styles.fixText}>FIX NOTIFS</Text>
            </Pressable>
            <Pressable style={styles.fixBtn} onPress={() => btPlayer.openAutostartSettings()}>
              <Text style={styles.fixText}>FIX AUTOSTART</Text>
            </Pressable>
            <Pressable style={styles.fixBtn} onPress={() => btPlayer.openBatterySaverSettings()}>
              <Text style={styles.fixText}>BATTERY SAVER</Text>
            </Pressable>
          </View>
          <Pressable style={styles.refreshBtn} onPress={() => void refreshAntiKill()}>
            <Ionicons name="refresh" size={13} color={colors.textDim} />
            <Text style={styles.refreshText}>REFRESH STATUS</Text>
          </Pressable>
        </Section>

        {/* 4 — Feed & Streaming */}
        <Section title="FEED & STREAMING" icon="globe-outline">
          <Row label="Stream resolver URL" hint="Offline Vault accepts only authorized HTTPS MP4 URLs from this resolver.">
            <View />
          </Row>
          <TextInput
            style={styles.input}
            value={s.streamResolverUrl}
            onChangeText={(v) => s.set('streamResolverUrl', v)}
            placeholder="https://resolver.example/api"
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Row label="AudD API token" hint="Song ID captures room audio through the microphone (not internal or headphone audio) and needs Internet access. A token may be needed if the anonymous trial is unavailable.">
            <View />
          </Row>
          <TextInput
            style={styles.input}
            value={s.auddToken}
            onChangeText={(v) => s.set('auddToken', v)}
            placeholder="AudD api_token (optional)"
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Row label="OpenSubtitles Api-Key" hint="Auto English .srt for movies >10 min">
            <View />
          </Row>
          <TextInput
            style={styles.input}
            value={s.opensubKey}
            onChangeText={(v) => s.set('opensubKey', v)}
            placeholder="opensubtitles.com Api-Key"
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Row label="Pre-buffer next videos" hint="Hidden native players prepare ahead">
            <Stepper value={s.prebufferCount} onChange={(v) => s.set('prebufferCount', v)} min={0} max={5} />
          </Row>

          {/* Module 3 — Data Mode Guardrail */}
          <Row label="Data mode" hint="Rolling pool download guardrail">
            <View style={styles.segment}>
              {(
                [
                  ['WIFI_AGGRESSIVE', 'WI-FI\nAGGRESSIVE'],
                  ['SMART_MOBILE', 'SMART\nMOBILE'],
                  ['WIFI_ONLY', 'WI-FI\nONLY'],
                ] as const
              ).map(([mode, label]) => (
                <Pressable
                  key={mode}
                  style={[styles.segmentItem, s.poolDataMode === mode && styles.segmentItemOn]}
                  onPress={() => {
                    s.set('poolDataMode', mode);
                    void btPlayer.poolConfigure(mode, s.poolTargetSize);
                  }}
                >
                  <Text style={[styles.segmentText, s.poolDataMode === mode && styles.segmentTextOn, styles.segmentMultiline]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </Row>
          <Row label="Pool target" hint="Auto-fill goal for the offline video pool">
            <Stepper
              value={s.poolTargetSize}
              onChange={(v) => {
                s.set('poolTargetSize', v);
                void btPlayer.poolConfigure(s.poolDataMode, v);
              }}
              suffix=" vids"
              step={500}
              min={500}
              max={3000}
            />
          </Row>
        </Section>

        {/* Connected Accounts (Module 1) */}
        <Section title="CONNECTED ACCOUNTS" icon="person-circle-outline">
          <Row
            label="YouTube / YouTube Music"
            hint={session.youtube ? 'Personal recommendations + playlists active' : 'Sign in for personalized Shorts & YTM'}
          >
            <View style={[styles.dot, { backgroundColor: session.youtube ? colors.success : colors.textFaint }]} />
          </Row>
          <View style={styles.fixRow}>
            <Pressable style={styles.fixBtn} onPress={() => setAuthService('youtube')}>
              <Text style={styles.fixText}>{session.youtube ? 'RECONNECT' : 'SIGN IN TO YOUTUBE'}</Text>
            </Pressable>
            {session.youtube ? (
              <Pressable
                style={[styles.fixBtn, styles.signOutBtn]}
                onPress={() => {
                  void btPlayer.webSessionClear('youtube').then(() => {
                    const set = useSettings.getState().set;
                    set('youtubeConnected', false);
                    // removeAllCookies wipes every service — re-check both.
                    void refreshSessions();
                  });
                }}
              >
                <Text style={styles.signOutText}>SIGN OUT & CLEAR COOKIES</Text>
              </Pressable>
            ) : null}
          </View>
          {session.youtube ? (
            <Text style={styles.connectedLabel}>YOUTUBE CONNECTED</Text>
          ) : null}

          <Pressable style={styles.refreshBtn} onPress={() => void refreshSessions()}>
            <Ionicons name="refresh" size={13} color={colors.textDim} />
            <Text style={styles.refreshText}>REFRESH SESSION STATUS</Text>
          </Pressable>
        </Section>

        {/* 5 — Video & Subtitles */}
        <Section title="VIDEO & SUBTITLES" icon="film-outline">
          <Row label="Default speed">
            <Stepper
              value={Math.round(s.defaultSpeed * 100)}
              onChange={(v) => s.set('defaultSpeed', v / 100)}
              suffix="%"
              step={25}
              min={50}
              max={200}
            />
          </Row>
          <Row label="Double-tap seek">
            <View style={styles.segment}>
              {([5, 10, 15, 30] as const).map((v) => (
                <Pressable
                  key={v}
                  style={[styles.segmentItem, s.doubleTapSeekSec === v && styles.segmentItemOn]}
                  onPress={() => s.set('doubleTapSeekSec', v)}
                >
                  <Text style={[styles.segmentText, s.doubleTapSeekSec === v && styles.segmentTextOn]}>{v}s</Text>
                </Pressable>
              ))}
            </View>
          </Row>
          <Row label="Default pinch mode">
            <View style={styles.segment}>
              {(['fit', 'fill'] as const).map((v) => (
                <Pressable
                  key={v}
                  style={[styles.segmentItem, s.pinchMode === v && styles.segmentItemOn]}
                  onPress={() => s.set('pinchMode', v)}
                >
                  <Text style={[styles.segmentText, s.pinchMode === v && styles.segmentTextOn]}>{v.toUpperCase()}</Text>
                </Pressable>
              ))}
            </View>
          </Row>
          <Row label="Ghost Mode remembers position">
            <Switch
              value={s.ghostRememberPosition}
              onValueChange={(v) => s.set('ghostRememberPosition', v)}
              trackColor={{ true: colors.cyan, false: colors.surfaceRaised }}
              thumbColor={colors.text}
            />
          </Row>
        </Section>

        {/* 6 — Stage, Vault & About */}
        <Section title="STAGE, VAULT & ABOUT" icon="hardware-chip-outline">
          <Row label="App theme" hint={`Home + stage skin — ${THEMES[s.theme].label}`}>
            <View style={styles.themeSwatches}>
              {(Object.keys(THEMES) as ThemeId[]).map((id) => {
                const on = s.theme === id;
                return (
                  <Pressable
                    key={id}
                    onPress={() => {
                      if (on) return;
                      s.set('theme', id);
                      // zustand→MMKV write is synchronous; give the press one
                      // frame, then reload so every StyleSheet re-captures the
                      // new palette (styles are frozen at module load).
                      setTimeout(() => btPlayer.reloadApp(), 220);
                    }}
                    style={[styles.themeSwatch, on && styles.themeSwatchOn, { backgroundColor: THEMES[id].swatch[0] }]}
                    accessibilityLabel={THEMES[id].label}
                  >
                    {on ? <Ionicons name="checkmark" size={13} color="#060709" /> : null}
                  </Pressable>
                );
              })}
            </View>
          </Row>
          <Row label="Gyro tilt on Stage">
            <Switch
              value={s.stageGyroTilt}
              onValueChange={(v) => s.set('stageGyroTilt', v)}
              trackColor={{ true: colors.cyan, false: colors.surfaceRaised }}
              thumbColor={colors.text}
            />
          </Row>
          <Row label="Vault biometric lock">
            <Switch
              value={s.vaultAuthEnabled}
              onValueChange={(v) => s.set('vaultAuthEnabled', v)}
              trackColor={{ true: colors.accent, false: colors.surfaceRaised }}
              thumbColor={colors.text}
            />
          </Row>
          <Row label="Waveform cache" hint={cacheCleared ? 'cleared ✓' : 'native PCM RMS cache'}>
            <Pressable
              style={styles.fixBtn}
              onPress={() => {
                clearWaveformCache();
                setCacheCleared(true);
              }}
            >
              <Text style={styles.fixText}>{cacheCleared ? 'CLEARED' : 'CLEAR'}</Text>
            </Pressable>
          </Row>
          <View style={styles.about}>
            <Text style={styles.aboutLine}>BT PLAYER 1.0.0</Text>
            <Text style={styles.aboutLine}>EQ {EQ_LABELS.join(' · ')}</Text>
            <Text style={styles.aboutLine}>LIMITER −1.0 dB / 1 ms / 60 ms · MEDIA3 1.9.1</Text>
            <Text style={styles.aboutLine}>LICENSE: GPL-3.0 (see LICENSE)</Text>
          </View>
        </Section>
      </ScrollView>

      {authService ? <AuthWebView onClose={() => setAuthService(null)} /> : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  back: { padding: 4 },
  headerTitle: { flex: 1, textAlign: 'center', fontFamily: fonts.mono, fontSize: 13, letterSpacing: 3, color: colors.accent },
  headerSpacer: { width: 30 },
  scroll: { paddingHorizontal: 14, paddingBottom: 40, gap: 12 },
  section: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.hairline,
    overflow: 'hidden',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    backgroundColor: colors.surfaceRaised,
  },
  sectionTitle: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 2, color: colors.text },
  sectionBody: { paddingHorizontal: 14, paddingVertical: 6 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  rowMeta: { flex: 1 },
  rowLabel: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  rowHint: { fontFamily: fonts.monoRegular, fontSize: 9.5, color: colors.textDim, marginTop: 2 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: { fontFamily: fonts.mono, fontSize: 15, color: colors.accent },
  stepValue: { fontFamily: fonts.mono, fontSize: 12, color: colors.text, minWidth: 52, textAlign: 'center' },
  dot: { width: 12, height: 12, borderRadius: 6 },
  fixRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 10 },
  fixBtn: {
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  fixText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1, color: colors.accent },
  themeSwatches: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  themeSwatch: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  themeSwatchOn: { borderColor: colors.text },
  refreshBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8 },
  refreshText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.2, color: colors.textDim },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: fonts.monoRegular,
    fontSize: 12,
    color: colors.cyan,
    marginBottom: 6,
  },
  segment: { flexDirection: 'row', gap: 4 },
  segmentItem: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  segmentItemOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  segmentText: { fontFamily: fonts.mono, fontSize: 10, color: colors.textDim },
  segmentTextOn: { color: colors.accent },
  segmentMultiline: { textAlign: 'center', fontSize: 8.5, lineHeight: 11 },
  signOutBtn: { borderColor: colors.danger, backgroundColor: 'rgba(255, 77, 94, 0.12)' },
  signOutText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 0.8, color: colors.danger },
  connectedLabel: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    letterSpacing: 1.6,
    color: colors.success,
    paddingBottom: 8,
  },
  about: { paddingVertical: 12, gap: 4 },
  aboutLine: { fontFamily: fonts.monoRegular, fontSize: 9, letterSpacing: 0.8, color: colors.textFaint },
});
