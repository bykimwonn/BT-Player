import { useEffect, useRef } from 'react';
import { btPlayer } from '../native/btPlayer';
import { usePlayer, type QueueItem } from '../stores/playerStore';
import { pushFft, updateKickAverage, getFft } from '../stores/fftStore';
import { useSettings } from '../stores/settingsStore';
import { regenerateAutoFavorites } from '../stores/playlistStore';
import { applyOutputProfile, getCurrentOutputKind, kindFromEvent } from '../services/outputProfiles';
import { useLibrary } from '../stores/libraryStore';
import { useVideo } from '../stores/videoStore';
import { effectiveEqGains, effectiveVolumePercent, resetTrackAudioAnalysis, sampleAdaptiveEq, sampleTrackGain } from '../services/audioEnhancement';
import { monitorHearingExposure } from '../services/hearingProtection';

let engineStarted = false;
let pipOwner: 'feed' | null = null;

/** Feed PiP ownership and Ghost Mode controls; Theater itself is removed. */
export function setPipOwner(owner: 'feed' | null): void {
  pipOwner = owner;
}

export function getPipOwner(): 'feed' | null {
  return pipOwner;
}

export function enterGhostMode(uri: string, title: string, artist: string, positionMs: number): void {
  useVideo.getState().enterGhost(positionMs, uri);
  playAudioQueue([{ id: `ghost:${uri}`, uri, title, artist, durationMs: 0 }], 0, positionMs);
}

/**
 * Boots the native engine bridge exactly once: subscribes to playback state,
 * track changes, FFT, audio-session handoff (DSP attach), output-device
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
    void btPlayer.webSessionInit().catch(() => {});
    void btPlayer.webSessionStatus()
      .then((status) => {
        if (status) useSettings.getState().set('youtubeConnected', !!status.youtube);
      })
      .catch(() => {});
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

let prevTrack: { id: string; durationMs: number } | null = null;
let lastPositionMs = 0;
let lastAutoPlayDevice = '';
let lastAutoPlayAt = 0;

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
      // completion_rate from position vs duration) for daily auto-favorites.
      if (prevTrack && prevTrack.id !== track.id) {
        btPlayer
          .trackRecord(prevTrack.id, lastPositionMs, prevTrack.durationMs)
          .catch(() => {});
      }
      prevTrack = { id: track.id, durationMs: track.durationMs || 0 };
      lastPositionMs = 0;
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

  // Attach DSP to the audio playback session.
  unsubs.push(
    btPlayer.onAudioSessionReady((e) => {
      const player = usePlayer.getState();
      btPlayer.dspAttach(e.sessionId);
      player.setAudioSession(e.sessionId);
      player.setDspTarget('music');
      pushDspSettings();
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

  void btPlayer.getOutputDevice().then((output) => {
    btPlayer.dspSetSpeakerSafe(output.isBuiltinSpeaker);
    applyOutputProfile(kindFromEvent(output), output.name);
  }).catch(() => {});

  unsubs.push(
    btPlayer.onOutputDeviceChanged((e) => {
      btPlayer.dspSetSpeakerSafe(e.isBuiltinSpeaker);
      applyOutputProfile(kindFromEvent(e), e.name);
      if (!e.connected || !e.isBluetooth) return;

      const normalized = e.name.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
      const approved = useSettings.getState().autoPlayDevices.some(
        (name) => name.trim().toLocaleLowerCase().replace(/\s+/g, ' ') === normalized
      );
      if (!approved) return;
      const now = Date.now();
      if (lastAutoPlayDevice === normalized && now - lastAutoPlayAt < 8000) return;
      lastAutoPlayDevice = normalized;
      lastAutoPlayAt = now;

      // Android may report a Bluetooth route just before Media3 restores its
      // queue. Give the service a short settle window and never interrupt audio.
      setTimeout(() => {
        const player = usePlayer.getState();
        if (player.playing) return;
        if (player.queue.length > 0) {
          btPlayer.play();
          return;
        }
        const last = useSettings.getState().lastSession;
        if (!last?.uri) return;
        const tracks = useLibrary.getState().tracks;
        const index = tracks.findIndex((track) => track.id === last.id);
        const queue = index >= 0
          ? tracks.map((track) => ({ id: track.id, uri: track.uri, title: track.title, artist: track.artist, durationMs: track.durationMs }))
          : [{ id: last.id, uri: last.uri, title: last.title, artist: last.artist, durationMs: last.durationMs }];
        playAudioQueue(queue, Math.max(0, index), last.positionMs, false);
      }, 700);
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


/** Play an audio queue through the native service (Music workspace / Ghost). */
export function playAudioQueue(
  items: QueueItem[],
  startIndex: number,
  startPositionMs = 0,
  startVisualizer = true
): void {
  const player = usePlayer.getState();
  player.setQueue(items);
  btPlayer.setQueue(items, startIndex, startPositionMs);
  btPlayer.play();
  // User-initiated playback starts the visualizer; Bluetooth auto-resume never
  // triggers an unexpected microphone-permission prompt.
  if (startVisualizer) void ensureVisualizer();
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
