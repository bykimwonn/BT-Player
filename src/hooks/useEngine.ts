import { useEffect, useRef } from 'react';
import { btPlayer } from '../native/btPlayer';
import { usePlayer, type QueueItem } from '../stores/playerStore';
import { pushFft, updateKickAverage, getFft } from '../stores/fftStore';
import { useSettings, DEFAULT_EQ } from '../stores/settingsStore';
import { useVideo } from '../stores/videoStore';
import { pushHistory, regenerateAutoFavorites } from '../stores/playlistStore';
import { applyOutputProfile, getCurrentOutputKind, kindFromEvent } from '../services/outputProfiles';
import { effectiveEqGains, effectiveVolumePercent, resetTrackAudioAnalysis, sampleAdaptiveEq, sampleTrackGain } from '../services/audioEnhancement';
import { monitorHearingExposure } from '../services/hearingProtection';

let engineStarted = false;

/**
 * Boots the native engine bridge exactly once: subscribes to playback state,
 * track changes, FFT, audio-session handoff (DSP attach), Musungo device
 * events and share intents, mirroring everything into the zustand stores.
 */
export function useEngineBootstrap(): void {
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (engineStarted) return;
    engineStarted = true;
    try {
      cleanupRef.current = subscribeAll();
    } catch (e) {
      // A single bad listener must never take down app launch.
      console.warn('[BTPlayer] bootstrap subscribe failed', e);
    }
    // Module 1 + 3: enable cookie persistence and push the persisted pool
    // guardrails into native prefs before any feed activity.
    void btPlayer.webSessionInit().catch(() => {});
    void btPlayer.webSessionStatus()
      .then((st) => {
        const set = useSettings.getState().set;
        if (st) {
          set('youtubeConnected', !!st.youtube);
        }
      })
      .catch(() => {});
    const poolCfg = useSettings.getState();
    void btPlayer.poolConfigure(poolCfg.poolDataMode, poolCfg.poolTargetSize).catch(() => {});
    void btPlayer.getState().then((s) => {
      if (s && typeof s === 'object' && 'playing' in s) {
        usePlayer.getState().applyNativeState(s as never);
      }
    });
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      engineStarted = false;
    };
  }, []);
}

// ENGINE 6: which surface owns the floating mini-window (theater vs feed)
// so onPipAction remote buttons only drive ONE player.
let pipOwner: 'theater' | 'feed' | null = null;
export function setPipOwner(owner: 'theater' | 'feed' | null): void {
  pipOwner = owner;
}
export function getPipOwner(): 'theater' | 'feed' | null {
  return pipOwner;
}

let prevTrack: { id: string; durationMs: number } | null = null;
let lastPositionMs = 0;

function subscribeAll(): () => void {
  const unsubs: { remove: () => void }[] = [];

  unsubs.push(
    btPlayer.onPlaybackState((state) => {
      usePlayer.getState().applyNativeState(state);
      if (typeof state.positionMs === 'number' && state.positionMs >= 0) {
        lastPositionMs = state.positionMs;
      }
    })
  );

  unsubs.push(
    btPlayer.onTrackChanged((track) => {
      // ENGINE 1: close out the previous track's telemetry (play_count +
      // completion_rate from position vs duration) and remember it for the
      // non-repeating smart shuffle.
      if (prevTrack && prevTrack.id !== track.id) {
        btPlayer
          .trackRecord(prevTrack.id, lastPositionMs, prevTrack.durationMs)
          .catch(() => {});
      }
      prevTrack = { id: track.id, durationMs: track.durationMs || 0 };
      lastPositionMs = 0;
      pushHistory(track.id);
      // Midnight rollover check — only hits native when 24h stale.
      void regenerateAutoFavorites().catch(() => {});
      usePlayer.getState().setCurrent(track);
      resetTrackAudioAnalysis(track.id);
      btPlayer.dspSetAutoLevelDb(0);
    })
  );

  unsubs.push(
    btPlayer.onMediaError((e) => {
      usePlayer.getState().setError(e.message);
    })
  );

  unsubs.push(
    btPlayer.onSleepTimerExpired(() => {
      usePlayer.setState({ playing: false, sleepRemainingMs: -1 });
    })
  );

  // DSP attach: music/ghost → ExoPlayer's own session; video → output mix (0).
  unsubs.push(
    btPlayer.onAudioSessionReady((e) => {
      const player = usePlayer.getState();
      if (player.dspAttachedTo !== 'video') {
        btPlayer.dspAttach(e.sessionId);
        player.setAudioSession(e.sessionId);
        player.setDspTarget('music');
        pushDspSettings();
      }
    })
  );

  unsubs.push(
    btPlayer.onFft((e) => {
      const bins = e.bins;
      pushFft(bins);
      updateKickAverage(getFft());
      const trackId = usePlayer.getState().current?.id;
      const settings = useSettings.getState();
      if (trackId && settings.autoLoudnessEnabled) {
        const gain = sampleTrackGain(trackId, bins);
        if (gain != null) btPlayer.dspSetAutoLevelDb(20 * Math.log10(gain));
      }
      if (settings.autoEqEnabled) {
        const liveEq = sampleAdaptiveEq(bins, settings.autoEqStrength);
        if (liveEq) btPlayer.dspSetEq(effectiveEqGains(settings, getCurrentOutputKind(), liveEq));
      }
    })
  );

  unsubs.push(
    btPlayer.onMusungoDevice(() => {
      // Musungo Force-One protocol: arm the locked Signature preset + badge.
      const s = useSettings.getState();
      s.applyPreset('musungo');
      pushDspSettings();
    })
  );

  unsubs.push(
    btPlayer.onOutputDeviceChanged((e) => {
      btPlayer.dspSetSpeakerSafe(e.isBuiltinSpeaker);
      // Adaptive Output engine: re-tune knobs for the connected device.
      applyOutputProfile(kindFromEvent(e));
    })
  );

  // crossfade + volume from settings → native
  const s = useSettings.getState();
  btPlayer.setCrossfadeSeconds(s.crossfadeSeconds);
  btPlayer.setVolume(effectiveVolumePercent(s.volumePercent, s.hearingProtectionEnabled, s.hearingProtectionLimitPercent));
  btPlayer.dspSetLimiter(s.limiterThresholdDb, 1, 60);
  btPlayer.dspSetAutoLevelDb(0);
  pushDspSettings();
  const hearingMonitor = setInterval(() => {
    void monitorHearingExposure(usePlayer.getState().playing);
  }, 60_000);
  const unsubscribeSettings = useSettings.subscribe((next, prev) => {
    if (next.volumePercent !== prev.volumePercent || next.hearingProtectionEnabled !== prev.hearingProtectionEnabled || next.hearingProtectionLimitPercent !== prev.hearingProtectionLimitPercent) {
      btPlayer.setVolume(effectiveVolumePercent(next.volumePercent, next.hearingProtectionEnabled, next.hearingProtectionLimitPercent));
    }
    if (next.autoLoudnessEnabled !== prev.autoLoudnessEnabled && !next.autoLoudnessEnabled) btPlayer.dspSetAutoLevelDb(0);
    if (next.activePreset !== prev.activePreset || next.customEq !== prev.customEq || next.adaptiveSound !== prev.adaptiveSound || next.autoEqEnabled !== prev.autoEqEnabled || next.autoEqStrength !== prev.autoEqStrength) pushDspSettings();
  });

  return () => { clearInterval(hearingMonitor); unsubscribeSettings(); unsubs.forEach((u) => u.remove()); };
}

/** Push current EQ/knob state into the native DSP chain. */
export function pushDspSettings(): void {
  const s = useSettings.getState();
  const gains = effectiveEqGains(s, getCurrentOutputKind());
  btPlayer.dspSetEq(gains);
  btPlayer.dspSetKnob('subBass', s.subBass);
  btPlayer.dspSetKnob('widener', s.widener);
  btPlayer.dspSetKnob('preAmp', s.preAmp);
  btPlayer.dspSetNightCinema(s.nightCinema);
  // Re-derive device profile knobs on top of the user base (no-op when the
  // current output is wired or adaptive sound is off).
  applyOutputProfile(getCurrentOutputKind());
}

function presetGains(preset: string): number[] {
  return DEFAULT_EQ[preset as keyof typeof DEFAULT_EQ] ?? DEFAULT_EQ.flat;
}

/** Play an audio queue through the native service (Music workspace / Ghost). */
export function playAudioQueue(items: QueueItem[], startIndex: number, startPositionMs = 0): void {
  const player = usePlayer.getState();
  player.setQueue(items);
  btPlayer.setQueue(items, startIndex, startPositionMs);
  btPlayer.play();
  // ensure visualizer + DSP are live for music
  ensureVisualizer();
}

export async function ensureVisualizer(): Promise<void> {
  if (btPlayer.isVisualizerRunning()) return;
  try {
    const perm = await btPlayer.requestRecordAudioPermission();
    // Explicit grant only — `undefined` must never slip through (§1).
    if ((perm as { granted?: boolean })?.granted === true) {
      btPlayer.startVisualizer();
    }
  } catch {
    /* visualizer unavailable — Stage shows the idle state */
  }
}

/** Ghost Mode: pause expo-video, hand the same URI to the native engine. */
export function enterGhostMode(uri: string, title: string, artist: string, positionMs: number): void {
  const v = useVideo.getState();
  v.enterGhost(positionMs, uri);
  playAudioQueue(
    [{ id: `ghost:${uri}`, uri, title, artist, durationMs: 0 }],
    0,
    positionMs
  );
}

export function exitGhostMode(): void {
  useVideo.getState().exitGhost();
  btPlayer.pause();
}
