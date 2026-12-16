import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { createTheaterPlayer } from '../services/nativeVideoPlayer';
import { BtVideoView } from '../../modules/bt-player-core/src/index';
import * as Brightness from 'expo-brightness';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useVideo } from '../stores/videoStore';
import { useSettings } from '../stores/settingsStore';
import { btPlayer } from '../native/btPlayer';
import { setPipOwner, getPipOwner, enterGhostMode, exitGhostMode, playAudioQueue } from '../hooks/useEngine';
import { resolveStreamUrl } from '../services/streamResolver';
import { parseSubtitles, type Cue } from '../services/subtitles';
import { fetchEnglishSubs } from '../services/autoSubs';
import { translateCached, useLiveCaptions, prepareTranslation, targetLang } from '../services/translate';
import { colors, fonts, radius } from '../theme';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const HUD_HIDE_MS = 2500;
const WAVEFORM = Array.from({ length: 56 }, (_, i) => 7 + ((i * 17 + i * i * 3) % 31));
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Gesture Video Theater — simple playback controls, left-edge volume and
 * right-edge brightness swipes, seek-bar scrubbing, double-tap play/pause,
 * hold-to-2.0×, rotation, subtitles, native PiP and Ghost Mode.
 */
export default function TheaterScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ index?: string }>();
  const { width, height } = useWindowDimensions();

  const queue = useVideo((s) => s.queue);
  const ghostActive = useVideo((s) => s.ghostActive);
  const ghostPositionMs = useVideo((s) => s.ghostPositionMs);
  const speed = useSettings((s) => s.defaultSpeed);
  const pinchMode = useSettings((s) => s.pinchMode);
  const setSetting = useSettings((s) => s.set);

  const startIndex = Math.max(0, Math.min(queue.length - 1, Number(params.index ?? 0)));
  const [activeIndex, setActiveIndex] = useState(startIndex);
  useEffect(() => setActiveIndex(startIndex), [startIndex]);
  const item = queue[activeIndex];

  const [hud, setHud] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [timelineWidth, setTimelineWidth] = useState(1);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [rate, setRate] = useState(speed);
  const [playing, setPlaying] = useState(true);
  const [brightnessLevel, setBrightnessLevel] = useState(0.72);
  const [volumeLevel, setVolumeLevel] = useState(0.8);
  const [contentFit, setContentFit] = useState<'contain' | 'cover' | 'original'>(pinchMode === 'fill' ? 'cover' : 'contain');
  const [rotation, setRotation] = useState(0);
  const [scrubShown, setScrubShown] = useState<number | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [subtitleSync, setSubtitleSync] = useState(useSettings.getState().subtitleSyncSec);
  // ENGINE 4: TRANSLATE → EN (Mode A cue translation / Mode B live captions)
  const translateOn = useSettings((st) => st.translateEnabled);
  const [cueTrans, setCueTrans] = useState<Record<number, string>>({});

  const [error, setError] = useState<string | null>(null);
  const [bgNote, setBgNote] = useState<string | null>(null);
  const [bgBusy, setBgBusy] = useState(false);

  /**
   * Background music: resolve an audio-only stream (YouTube) — or hand a
   * local file straight over — to the native music engine, which keeps
   * playing with the screen off and shows media controls in the shade.
   */
  const playAsMusic = async () => {
    if (!item || bgBusy) return;
    setBgBusy(true);
    try {
      const yt = item.uri.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{11})/)?.[1];
      let url = item.uri;
      if (yt) {
        const resolved = await resolveStreamUrl(yt, true);
        if (!resolved) {
          setBgNote('NO AUDIO STREAM FOUND — TRY AGAIN');
          setTimeout(() => setBgNote(null), 2600);
          return;
        }
        url = resolved;
      }
      playAudioQueue(
        [
          {
            id: `bg:${yt ?? item.uri}`,
            uri: url,
            title: item.title,
            artist: (item as { creator?: string }).creator ?? 'YouTube',
            durationMs: (item as { durationMs?: number }).durationMs ?? 0,
          },
        ],
        0,
        0
      );
      setBgNote('PLAYING AS MUSIC · BACKGROUND READY');
      setTimeout(() => setBgNote(null), 2600);
    } finally {
      setBgBusy(false);
    }
  };

  // ENGINE 2: native FFmpeg player (NextLib renderers) behind the same API.
  const player = useMemo(
    () => createTheaterPlayer(queue[startIndex]?.uri ?? '', true, speed),
    // Keep one native engine wrapper for this theater session; replacing it
    // while changing items can race a release against the next videoOpen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => () => player.release(), [player]);

  // — HUD auto-hide —
  const bumpHud = useCallback(() => {
    setHud(true);
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => setHud(false), HUD_HIDE_MS);
  }, []);

  useEffect(() => {
    bumpHud();
    return () => {
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, [bumpHud]);

  // — player events —
  useEffect(() => {
    const subs = [
      player.addListener('playingChange', ({ isPlaying }) => setPlaying(!!isPlaying)),
      player.addListener('timeUpdate', (e) => {
        setPositionSec(e.currentTime);
        const d = player.duration;
        const knownDuration = Number.isFinite(d) && d > 0 ? d : (item?.durationMs ?? 0) / 1000;
        if (knownDuration > 0) setDurationSec(knownDuration);
      }),
      player.addListener('statusChange', ({ status, message }) => {
        if (status === 'error') {
          setError(message ? `VIDEO ERROR: ${String(message).slice(0, 80)}` : 'VIDEO COULD NOT BE OPENED');
          return;
        }
        if (status === 'readyToPlay') {
          setError(null);
          const d = player.duration;
          const knownDuration = Number.isFinite(d) && d > 0 ? d : (item?.durationMs ?? 0) / 1000;
          if (knownDuration > 0) setDurationSec(knownDuration);
        }
      }),
      player.addListener('playToEnd', () => {
        const nextIndex = activeIndex + 1;
        if (nextIndex < queue.length) {
          player.replace(queue[nextIndex].uri);
          setActiveIndex(nextIndex);
          useVideo.getState().setIndex(nextIndex);
          setPositionSec(0);
          setDurationSec((queue[nextIndex]?.durationMs ?? 0) / 1000);
          setPlaying(true);
        }
      }),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [player, queue, activeIndex, item?.durationMs]);

  useEffect(() => {
    player.playbackRate = rate;
  }, [rate, player]);

  // — ghost hand-off: pause video, native audio keeps playing —
  useEffect(() => {
    if (ghostActive) player.pause();
  }, [ghostActive, player]);

  const activeCue = useMemo(() => {
    if (!cues.length) return null;
    const t = positionSec + subtitleSync;
    return cues.find((c) => t >= c.start && t <= c.end) ?? null;
  }, [cues, positionSec, subtitleSync]);

  // ENGINE 4 Step 1: sibling .srt / .en.srt beside the file, else auto-fetch
  // from OpenSubtitles for movies longer than 10 minutes.
  useEffect(() => {
    if (!item) return;
    let alive = true;
    setCues([]);
    setCueTrans({});
    const filename = decodeURIComponent(
      (item.uri.split('/').pop() ?? item.title ?? 'video').replace(/\?.*$/, '')
    );
    const trySibling = async (path: string) => {
      const base = path.replace(/\.[a-z0-9]+$/i, '');
      for (const candidate of [`${base}.srt`, `${base}.en.srt`]) {
        try {
          const f = new File(candidate);
          if (f.exists) {
            const parsed = parseSubtitles(await f.text());
            if (parsed.length > 0) {
              if (alive) setCues(parsed);
              return true;
            }
          }
        } catch {
          /* next */
        }
      }
      return false;
    };
    const autoFetch = async () => {
      if (item.durationMs < 10 * 60 * 1000) return;
      const got = await fetchEnglishSubs({
        uri: item.uri,
        filename,
        durationMs: item.durationMs,
      });
      if (alive && got && got.length > 0) setCues(got);
    };
    if (item.uri.startsWith('file://')) {
      const path = decodeURIComponent(item.uri.replace('file://', ''));
      void trySibling(path).then((hit) => {
        if (!hit) void autoFetch();
      });
    } else if (item.uri.startsWith('content://') || item.uri.startsWith('/')) {
      void autoFetch();
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.uri]);

  // ENGINE 4 Mode A: translate each active cue on demand (MMKV-cached).
  useEffect(() => {
    if (!translateOn || !activeCue) return;
    if (cueTrans[activeCue.start] !== undefined) return;
    let alive = true;
    void translateCached(activeCue.text, 'auto', targetLang()).then((t) => {
      if (alive && t) {
        setCueTrans((prev) => ({ ...prev, [activeCue.start]: t }));
      }
    });
    return () => {
      alive = false;
    };
  }, [translateOn, activeCue, cueTrans]);

  // Prepare the ML Kit model once when the toggle turns on.
  useEffect(() => {
    if (translateOn) void prepareTranslation(targetLang()).catch(() => {});
  }, [translateOn]);

  // ENGINE 4 Mode B: no subtitle track → live voice translate overlay.
  const liveCaption = useLiveCaptions(translateOn && cues.length === 0, '');

  const togglePlay = useCallback(() => {
    if (player.playing) player.pause();
    else player.play();
    bumpHud();
  }, [player, bumpHud]);

  const selectVideo = useCallback((nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= queue.length) return;
    player.replace(queue[nextIndex].uri);
    setPlaying(true);
    setActiveIndex(nextIndex);
    useVideo.getState().setIndex(nextIndex);
    setPositionSec(0);
    setDurationSec((queue[nextIndex]?.durationMs ?? 0) / 1000);
    setMenuOpen(false);
    bumpHud();
  }, [queue, player, bumpHud]);

  const previousVideo = useCallback(() => {
    if (positionSec > 3) {
      player.currentTime = 0;
      setPositionSec(0);
    } else {
      selectVideo(activeIndex - 1);
    }
  }, [positionSec, player, selectVideo, activeIndex]);

  const nextVideo = useCallback(() => selectVideo(activeIndex + 1), [activeIndex, selectVideo]);

  const seekTo = useCallback((seconds: number) => {
    const duration = durationSec > 0 ? durationSec : Infinity;
    const target = Math.max(0, Math.min(duration, seconds));
    player.currentTime = target;
    setPositionSec(target);
    setScrubShown(null);
  }, [durationSec, player]);

  const seekFromX = useCallback((x: number) => {
    if (timelineWidth <= 0 || durationSec <= 0) return;
    seekTo((Math.max(0, Math.min(timelineWidth, x)) / timelineWidth) * durationSec);
  }, [timelineWidth, durationSec, seekTo]);

  const doGhost = useCallback(() => {
    if (ghostActive) {
      exitGhostMode();
      player.currentTime = ghostPositionMs / 1000;
      player.play();
      bumpHud();
    } else {
      player.pause();
      enterGhostMode(item?.uri ?? '', item?.title ?? 'Video', 'Theater', player.currentTime * 1000);
      bumpHud();
    }
  }, [ghostActive, ghostPositionMs, player, item, bumpHud]);

  const loadSubtitles = useCallback(async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/x-subrip', 'text/vtt', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const file = new File(res.assets[0].uri);
      const text = file.text();
      const parsed = parseSubtitles(await text);
      setCues(parsed);
      bumpHud();
    } catch {
      setError('SUBTITLE LOAD FAILED');
    }
  }, [bumpHud]);

  // ENGINE 2: dual-audio (.mkv) track cycling with a transient HUD tag.
  const flashRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cycleAudioTrack = useCallback(async () => {
    try {
      const groups = await btPlayer.videoTracks();
      const audio = groups.find((g) => g.type === 'AUDIO');
      if (!audio || audio.tracks.length < 2) {
        setError('SINGLE AUDIO TRACK');
      } else {
        const cur = audio.tracks.findIndex((t) => t.selected);
        const nextIdx = ((cur < 0 ? 0 : cur) + 1) % audio.tracks.length;
        await btPlayer.videoSelectAudio(audio.groupIndex, audio.tracks[nextIdx].trackIndex);
        setError(`AUDIO: ${audio.tracks[nextIdx].label.toUpperCase()}`);
      }
      if (flashRef.current) clearTimeout(flashRef.current);
      flashRef.current = setTimeout(() => setError(null), 2200);
    } catch {
      /* track query unavailable */
    }
  }, []);

  const pickSpeed = useCallback(() => {
    const idx = SPEEDS.indexOf(rate);
    setRate(SPEEDS[(idx + 1) % SPEEDS.length]);
    bumpHud();
  }, [rate, bumpHud]);

  const adjustSync = useCallback(
    (delta: number) => {
      const next = Math.max(-5, Math.min(5, Math.round((subtitleSync + delta) * 10) / 10));
      setSubtitleSync(next);
      setSetting('subtitleSyncSec', next);
      bumpHud();
    },
    [subtitleSync, setSetting, bumpHud]
  );

  // ENGINE 6: native activity PiP — RemoteActions (rewind/toggle/next) + auto
  // enter via onUserLeaveHint when Home is pressed during playback.
  const togglePip = useCallback(async () => {
    try {
      const res = await btPlayer.enterPip();
      if (res !== 'ok') setError('PIP UNAVAILABLE');
    } catch {
      setError('PIP UNAVAILABLE');
    }
  }, []);

  useEffect(() => {
    setPipOwner('theater');
    void btPlayer.setPiPContext(!ghostActive && player.playing, 16, 9);
    const playingSub = player.addListener('playingChange', () => {
      void btPlayer.setPiPContext(!ghostActive && player.playing, 16, 9);
    });
    const pipSub = btPlayer.onPipAction((e) => {
      if (getPipOwner() !== 'theater') return;
      if (e.action === 'toggle') {
        if (player.playing) player.pause();
        else player.play();
      } else if (e.action === 'rewind') {
        player.seekBy(-10000);
      }
      // 'next' — the gesture theater plays one item; no queue to advance.
    });
    return () => {
      playingSub.remove();
      pipSub.remove();
      void btPlayer.setPiPContext(false, 16, 9);
      if (getPipOwner() === 'theater') setPipOwner(null);
    };
  }, [player, ghostActive]);

  // — gesture shared values —
  const brightnessBase = useSharedValue(0.5);
  const volumeBase = useSharedValue(0.8);
  const zoomSV = useSharedValue(1);
  const hudSV = useSharedValue(1);

  useEffect(() => {
    void Brightness.getBrightnessAsync().then((b) => {
      brightnessBase.value = b;
      setBrightnessLevel(b);
    });
    void btPlayer.videoGetVolume().then((v) => {
      volumeBase.value = v / 100;
      setVolumeLevel(v / 100);
    });
  }, [brightnessBase, volumeBase]);

  const showBrightness = (v: number) => setBrightnessLevel(v);
  const showVolume = (v: number) => setVolumeLevel(v / 100);
  const previewSeek = (x: number) => {
    if (durationSec <= 0 || timelineWidth <= 0) return;
    const ratio = Math.max(0, Math.min(1, x / timelineWidth));
    setScrubShown(ratio * durationSec);
  };
  const setHudJs = (v: boolean) => setHud(v);

  // NOTE: shared values captured by edgePan worklets MUST be declared before
  // the gesture — reanimated snapshots the closure at creation time, and a
  // later `const` would be undefined inside the worklet (crash: "Cannot set
  // property 'value' of undefined").
  const mode = useSharedValue<'idle' | 'brightness' | 'volume'>('idle');
  const startY = useSharedValue(0);
  const base = useSharedValue(0);

  const edgePan = Gesture.Pan()
    .maxPointers(1)
    .activeOffsetX([-12, 12])
    .activeOffsetY([-12, 12])
    .onBegin((e) => {
      'worklet';
      if (e.x < width * 0.22) {
        mode.value = 'volume';
        startY.value = e.y;
        base.value = volumeBase.value;
      } else if (e.x > width * 0.78) {
        mode.value = 'brightness';
        startY.value = e.y;
        base.value = brightnessBase.value;
      } else {
        mode.value = 'idle';
      }
    })
    .onUpdate((e) => {
      'worklet';
      if (mode.value === 'volume') {
        const delta = ((startY.value - e.y) / height) * 1.2;
        const next = Math.max(0, Math.min(1, base.value + delta));
        volumeBase.value = next;
        runOnJS(showVolume)(Math.round(next * 100));
      } else if (mode.value === 'brightness') {
        const delta = ((startY.value - e.y) / height) * 0.75;
        const next = Math.max(0.02, Math.min(1, base.value + delta));
        brightnessBase.value = next;
        runOnJS(showBrightness)(next);
      }
    })
    .onEnd(() => {
      'worklet';
      if (mode.value === 'volume') {
        runOnJS(applyVolume)(volumeBase.value * 100);
      } else if (mode.value === 'brightness') {
        runOnJS(applyBrightness)(brightnessBase.value);
      }
      mode.value = 'idle';
      runOnJS(setHudJs)(true);
    });

  const applyBrightness = async (v: number) => {
    try {
      await Brightness.setBrightnessAsync(v);
    } catch {
      /* permission-less activity brightness is best effort */
    }
  };
  const applyVolume = async (v: number) => {
    await btPlayer.videoSetVolume(Math.max(0, Math.min(100, v)));
  };
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      'worklet';
      runOnJS(togglePlay)();
    });

  const holdFast = Gesture.LongPress()
    .minDuration(320)
    .onStart(() => {
      'worklet';
      runOnJS(setRate)(2);
    })
    .onFinalize(() => {
      'worklet';
      runOnJS(setRate)(speed);
    });

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      'worklet';
      zoomSV.value = Math.max(1, Math.min(2, e.scale));
    })
    .onEnd(() => {
      'worklet';
      const z = zoomSV.value;
      if (z <= 1.15) runOnJS(setContentFit)(pinchMode === 'fill' ? 'cover' : 'contain');
      else runOnJS(setContentFit)('cover');
      zoomSV.value = withTiming(z >= 1.6 ? 2 : z <= 1.15 ? 1 : z);
    });

  const timelinePan = Gesture.Pan()
    .minDistance(4)
    .onUpdate((e) => {
      'worklet';
      runOnJS(previewSeek)(e.x);
    })
    .onEnd((e) => {
      'worklet';
      runOnJS(seekFromX)(e.x);
    });
  const timelineTap = Gesture.Tap().onEnd((e) => {
    'worklet';
    runOnJS(seekFromX)(e.x);
  });
  const timelineGesture = Gesture.Exclusive(timelinePan, timelineTap);

  const tapToggleHud = Gesture.Tap()
    .maxDuration(280)
    .onEnd(() => {
      'worklet';
      runOnJS(setHudJs)(!hud);
    });

  const composed = Gesture.Simultaneous(
    Gesture.Exclusive(doubleTap, edgePan, holdFast, pinch),
    tapToggleHud
  );

  const zoomStyle = useAnimatedStyle(() => ({
    transform: [{ scale: zoomSV.value }],
  }));

  const scrimStyle = useAnimatedStyle(() => ({
    opacity: hudSV.value,
  }));

  useEffect(() => {
    hudSV.value = withTiming(hud ? 1 : 0, { duration: 220 });
  }, [hud, hudSV]);

  const chooseMenu = (action: () => void) => {
    setMenuOpen(false);
    action();
  };

  if (!item) {
    return (
      <View style={styles.missing}>
        <Text style={styles.missingText}>NO VIDEO IN QUEUE</Text>
        <Pressable onPress={() => router.back()} style={styles.missingBtn}>
          <Text style={styles.missingBtnText}>BACK</Text>
        </Pressable>
      </View>
    );
  }

  const progress = durationSec > 0 ? Math.max(0, Math.min(1, positionSec / durationSec)) : 0;

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <SafeAreaView edges={['top', 'bottom']} style={styles.page}>
        <View style={styles.pageContent}>
          <Animated.View
            pointerEvents={hud ? 'box-none' : 'none'}
            style={[styles.headerGroup, scrimStyle]}
          >
            <View style={styles.header}>
            <Pressable style={styles.backButton} onPress={() => router.back()} hitSlop={10}>
              <Ionicons name="chevron-back" size={23} color={colors.text} />
            </Pressable>
            <View style={styles.brandBlock}>
              <Text style={styles.brandTitle}>BT PLAYER <Text style={styles.brandSlash}>{'//'}</Text></Text>
              <Text style={styles.brandSubtitle}>GESTURE VIDEO THEATER &amp; GHOST MODE</Text>
            </View>
            <View style={styles.headerRight}>
              <Pressable style={styles.rotationBadge} onPress={() => setRotation((r) => (r + 90) % 360)}>
                <Ionicons name="sync-outline" size={14} color={colors.accent} />
                <Text style={styles.qualityText}>{rotation}°</Text>
              </Pressable>
              <Pressable
                style={styles.moreButton}
                onPress={() => {
                  bumpHud();
                  setMenuOpen((open) => !open);
                }}
                accessibilityLabel="More video controls"
                hitSlop={10}
              >
                <Ionicons name={menuOpen ? 'close' : 'ellipsis-horizontal'} size={20} color={colors.text} />
              </Pressable>
            </View>
            </View>

            <View style={styles.hintPill}>
              <Text style={styles.hintText}>TAP → CONTROLS   ·   HOLD → 2.0× SPEED</Text>
            </View>
          </Animated.View>

          {menuOpen ? (
            <>
              <Pressable style={styles.menuBackdrop} onPress={() => setMenuOpen(false)} />
              <View style={styles.moreMenu}>
                <Text style={styles.menuTitle}>VIDEO OPTIONS</Text>
                <View style={styles.menuGrid}>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => {
                    const next = contentFit === 'contain' ? 'cover' : 'contain';
                    setContentFit(next);
                    setSetting('pinchMode', next === 'cover' ? 'fill' : 'fit');
                  })}>
                    <Ionicons name="resize-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>{contentFit === 'contain' ? 'FILL SCREEN' : 'FIT VIDEO'}</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void cycleAudioTrack())}>
                    <Ionicons name="musical-notes-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>AUDIO TRACK</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void loadSubtitles())}>
                    <Ionicons name="document-text-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>SUBTITLES</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(pickSpeed)}>
                    <Text style={styles.menuSpeed}>{rate.toFixed(1)}×</Text>
                    <Text style={styles.menuItemText}>SPEED</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => setSetting('translateEnabled', !translateOn))}>
                    <Ionicons name="language-outline" size={17} color={translateOn ? colors.accent : colors.textDim} />
                    <Text style={styles.menuItemText}>{translateOn ? 'TRANSLATE ON' : 'TRANSLATE'}</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void togglePip())}>
                    <Ionicons name="scan-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>PICTURE IN PICTURE</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(doGhost)}>
                    <Ionicons name="headset-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>{ghostActive ? 'RETURN TO VIDEO' : 'GHOST MODE'}</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void playAsMusic())}>
                    <Ionicons name="play-circle-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>PLAY AS AUDIO</Text>
                  </Pressable>
                  <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => router.push('/settings'))}>
                    <Ionicons name="settings-outline" size={17} color={colors.accent} />
                    <Text style={styles.menuItemText}>SETTINGS</Text>
                  </Pressable>
                </View>
                <View style={styles.menuSyncRow}>
                  <Pressable style={styles.menuSync} onPress={() => adjustSync(-0.1)}><Text style={styles.menuSyncText}>SYNC −</Text></Pressable>
                  <Text style={styles.syncReadout}>{subtitleSync.toFixed(1)}s</Text>
                  <Pressable style={styles.menuSync} onPress={() => adjustSync(0.1)}><Text style={styles.menuSyncText}>SYNC +</Text></Pressable>
                </View>
              </View>
            </>
          ) : null}

          <GestureDetector gesture={composed}>
            <View style={styles.videoStage}>
              <Animated.View style={[styles.videoFrame, zoomStyle]}>
                <BtVideoView
                  active
                  style={StyleSheet.absoluteFill}
                  contentFit={contentFit}
                  rotation={rotation}
                />
                <View style={styles.videoScrim} pointerEvents="none" />

                <View style={[styles.levelPanel, styles.levelLeft]} pointerEvents="none">
                  <Ionicons name="volume-high-outline" size={15} color={colors.text} />
                  <View style={styles.levelTrack}>
                    <View style={[styles.levelFill, { height: `${volumeLevel * 100}%` }]} />
                  </View>
                  <Text style={styles.levelLabel}>VOLUME</Text>
                  <Text style={styles.levelValue}>{Math.round(volumeLevel * 100)}%</Text>
                </View>
                <View style={[styles.levelPanel, styles.levelRight]} pointerEvents="none">
                  <Ionicons name="sunny-outline" size={15} color={colors.text} />
                  <View style={styles.levelTrack}>
                    <View style={[styles.levelFill, { height: `${Math.min(100, brightnessLevel * 100)}%` }]} />
                  </View>
                  <Text style={styles.levelLabel}>BRIGHTNESS</Text>
                  <Text style={styles.levelValue}>{Math.round(brightnessLevel * 100)}%</Text>
                </View>

                <View style={styles.videoTimeBadge}>
                  <Text style={styles.videoTimeText}>{fmtSec(positionSec)} / {fmtSec(durationSec)}</Text>
                </View>

                {activeCue ? (
                  <View style={styles.cueWrap} pointerEvents="none">
                    <Text style={styles.cue}>{activeCue.text}</Text>
                    {translateOn && cueTrans[activeCue.start] ? (
                      <Text style={styles.cueTranslated}>{cueTrans[activeCue.start]}</Text>
                    ) : null}
                  </View>
                ) : null}
                {!activeCue && liveCaption ? (
                  <View style={styles.liveCaptionWrap} pointerEvents="none">
                    {liveCaption.translated ? <Text style={styles.liveCaptionMain}>{liveCaption.translated}</Text> : null}
                    {liveCaption.translated && liveCaption.original
                      ? <Text style={styles.liveCaptionSub}>{liveCaption.original}</Text>
                      : <Text style={styles.liveCaptionMain}>{liveCaption.original}</Text>}
                  </View>
                ) : null}
              </Animated.View>
            </View>
          </GestureDetector>

          <Animated.View
            pointerEvents={hud ? 'box-none' : 'none'}
            style={[styles.footerGroup, scrimStyle]}
          >
          <View style={styles.audioVisual}>
            <View style={styles.waveform} pointerEvents="none">
              {WAVEFORM.map((bar, index) => (
                <View key={index} style={[styles.waveBar, { height: bar, backgroundColor: index / WAVEFORM.length <= progress ? colors.accent : 'rgba(255,255,255,0.18)' }]} />
              ))}
            </View>
            <GestureDetector gesture={timelineGesture}>
              <View
                style={styles.seekBarHitbox}
                onLayout={(event) => setTimelineWidth(event.nativeEvent.layout.width)}
                accessibilityRole="adjustable"
                accessibilityLabel="Video position"
              >
                <View style={styles.timelineTrack}>
                  <View style={[styles.timelineFill, { width: `${progress * 100}%` }]} />
                  <View style={[styles.timelineThumb, { left: `${progress * 100}%` }]} />
                </View>
              </View>
            </GestureDetector>
            <View style={styles.trackMeta}>
              <Text numberOfLines={1} style={styles.trackCurrent}>
                {fmtSec(scrubShown ?? positionSec)}  ·  {item.title.toUpperCase()}
              </Text>
              <Text style={styles.trackDuration}>{fmtSec(durationSec)}</Text>
            </View>
          </View>

          <View style={styles.controlBar}>
            <Pressable style={styles.queueControl} onPress={previousVideo} disabled={activeIndex <= 0}>
              <Ionicons name="play-skip-back" size={22} color={activeIndex <= 0 ? colors.textFaint : colors.text} />
              <Text style={styles.controlLabel}>PREVIOUS</Text>
            </Pressable>
            <Pressable style={styles.controlPlay} onPress={togglePlay}>
              <Ionicons name={playing ? 'pause' : 'play'} size={23} color={colors.bg} />
            </Pressable>
            <Pressable style={styles.queueControl} onPress={nextVideo} disabled={activeIndex >= queue.length - 1}>
              <Ionicons name="play-skip-forward" size={22} color={activeIndex >= queue.length - 1 ? colors.textFaint : colors.text} />
              <Text style={styles.controlLabel}>NEXT</Text>
            </Pressable>
          </View>
          </Animated.View>
        </View>

        {ghostActive ? (
          <View style={styles.ghostToast} pointerEvents="none">
            <Ionicons name="headset" size={14} color={colors.accent} />
            <Text style={styles.ghostToastText}>GHOST MODE — AUDIO ONLY</Text>
          </View>
        ) : null}
        {scrubShown != null ? <View style={styles.scrubOverlay} pointerEvents="none"><Text style={styles.scrubText}>{fmtSec(scrubShown)}</Text></View> : null}
        {error ? <View style={styles.errorTag} pointerEvents="none"><Text style={styles.errorText}>{error}</Text></View> : null}
        {bgNote ? <View style={styles.noteTag} pointerEvents="none"><Ionicons name="musical-notes" size={13} color={colors.accent} /><Text style={styles.noteText}>{bgNote}</Text></View> : null}
      </SafeAreaView>
    </View>
  );
}

function fmtSec(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const t = Math.floor(s);
  const m = Math.floor(t / 60);
  const sec = t % 60;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#08090b' },
  page: { flex: 1, paddingHorizontal: 14, backgroundColor: '#08090b' },
  pageContent: { flex: 1, justifyContent: 'space-between', gap: 10, paddingBottom: 8 },
  headerGroup: { gap: 14 },
  footerGroup: { gap: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 58 },
  backButton: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#1c1d20', alignItems: 'center', justifyContent: 'center' },
  brandBlock: { flex: 1, minWidth: 0 },
  brandTitle: { color: '#f2f2f4', fontFamily: fonts.mono, fontWeight: '700', fontSize: 17, letterSpacing: 1.5 },
  brandSlash: { color: colors.accent },
  brandSubtitle: { color: '#94959b', fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 1.1, marginTop: 3 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  rotationBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: 'rgba(255,107,0,0.35)', paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#17181a' },
  moreButton: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center', backgroundColor: '#17181a' },
  qualityText: { color: '#bfc0c4', fontFamily: fonts.mono, fontSize: 8, letterSpacing: 0.7 },
  menuBackdrop: { ...StyleSheet.absoluteFill, zIndex: 40, backgroundColor: 'rgba(0,0,0,0.28)' },
  moreMenu: { position: 'absolute', zIndex: 50, top: 58, right: 0, width: 300, maxWidth: '94%', padding: 14, borderRadius: 18, backgroundColor: '#1b1c20', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16, elevation: 12 },
  menuTitle: { color: colors.accent, fontFamily: fonts.mono, fontWeight: '700', fontSize: 10, letterSpacing: 2, marginBottom: 10 },
  menuGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  menuItem: { width: '48%', minHeight: 42, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 9, backgroundColor: '#25262a', flexDirection: 'row', alignItems: 'center', gap: 7 },
  menuItemText: { flexShrink: 1, color: '#dedfe2', fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 0.5 },
  menuSpeed: { color: colors.accent, fontFamily: fonts.mono, fontSize: 11, fontWeight: '700', minWidth: 26 },
  menuSyncRow: { marginTop: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 },
  menuSync: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: '#25262a' },
  menuSyncText: { color: '#d4d5d8', fontFamily: fonts.mono, fontSize: 8, letterSpacing: 0.5 },
  hintPill: { alignSelf: 'center', borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: '#18191c', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  hintText: { color: '#a7a8ae', fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 0.9 },
  videoStage: { width: '100%', alignItems: 'center', justifyContent: 'center' },
  videoFrame: { width: '100%', aspectRatio: 16 / 9, overflow: 'hidden', backgroundColor: '#000', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.09)' },
  videoScrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.08)' },
  levelPanel: { position: 'absolute', top: '18%', bottom: '18%', width: 42, borderRadius: 22, paddingVertical: 9, alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(18,19,21,0.76)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  levelLeft: { left: 10 },
  levelRight: { right: 10 },
  levelTrack: { flex: 1, width: 5, maxHeight: 88, marginVertical: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.18)', justifyContent: 'flex-end', overflow: 'hidden' },
  levelFill: { width: '100%', borderRadius: 3, backgroundColor: colors.accent },
  levelLabel: { fontFamily: fonts.mono, fontSize: 5.5, color: '#c3c4c7', letterSpacing: 0.2, transform: [{ rotate: '-90deg' }], width: 52, textAlign: 'center' },
  levelValue: { fontFamily: fonts.mono, fontSize: 7, color: colors.accent },
  centerControls: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 12 },
  skipButton: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,21,24,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  skipLabel: { position: 'absolute', bottom: 3, color: '#ddd', fontFamily: fonts.mono, fontSize: 6 },
  playButton: { width: 70, height: 70, borderRadius: 35, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,107,0,0.76)', borderWidth: 1, borderColor: 'rgba(255,190,125,0.7)', shadowColor: colors.accent, shadowOpacity: 0.45, shadowRadius: 14, elevation: 7 },
  videoTimeBadge: { position: 'absolute', right: 10, bottom: 9, backgroundColor: 'rgba(0,0,0,0.65)', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 5 },
  videoTimeText: { color: '#fff', fontFamily: fonts.mono, fontSize: 8 },
  audioVisual: { gap: 6, paddingHorizontal: 6 },
  waveform: { height: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 2, overflow: 'hidden' },
  waveBar: { flex: 1, minWidth: 2, maxWidth: 4, borderRadius: 2 },
  seekBarHitbox: { width: '100%', height: 24, justifyContent: 'center', paddingHorizontal: 1 },
  timelineThumb: { position: 'absolute', top: -3, width: 10, height: 10, marginLeft: -5, borderRadius: 5, backgroundColor: colors.accent, shadowColor: colors.accent, shadowOpacity: 0.7, shadowRadius: 6 },
  trackMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  trackCurrent: { flex: 1, color: '#a3a4aa', fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 0.5 },
  trackDuration: { color: '#a3a4aa', fontFamily: fonts.mono, fontSize: 8 },
  subtitleTools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 5 },
  miniTool: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 6, backgroundColor: '#17181a', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  miniToolOn: { borderColor: 'rgba(255,107,0,0.55)', backgroundColor: 'rgba(255,107,0,0.12)' },
  miniToolText: { color: '#9b9ca2', fontFamily: fonts.mono, fontSize: 6.5, letterSpacing: 0.4 },
  miniToolTextOn: { color: colors.accent },
  syncReadout: { color: colors.accent, fontFamily: fonts.mono, fontSize: 7, minWidth: 27, textAlign: 'center' },
  controlBar: { minHeight: 62, paddingHorizontal: 16, borderRadius: 32, borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)', backgroundColor: '#191a1d', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', gap: 18 },
  queueControl: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 5 },
  controlLabel: { color: '#a4a5ab', fontFamily: fonts.mono, fontSize: 7, letterSpacing: 0.45, textAlign: 'center' },
  controlPlay: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent },
  ghostSection: { alignItems: 'center', gap: 7 },
  ghostPill: { minHeight: 42, minWidth: '70%', paddingHorizontal: 18, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.accent, backgroundColor: 'rgba(255,107,0,0.13)', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, shadowColor: colors.accent, shadowOpacity: 0.45, shadowRadius: 10, elevation: 5 },
  ghostPillActive: { backgroundColor: 'rgba(255,107,0,0.28)' },
  ghostPillText: { color: colors.accent, fontFamily: fonts.mono, fontWeight: '700', fontSize: 9, letterSpacing: 0.8 },
  ghostHint: { color: '#73747a', fontFamily: fonts.mono, fontSize: 6.5, letterSpacing: 0.7 },
  engineCard: { minHeight: 56, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.13)', backgroundColor: '#17181a', flexDirection: 'row', alignItems: 'center', gap: 10 },
  recordIcon: { width: 40, height: 40, borderRadius: 10, backgroundColor: '#252629', borderWidth: 1, borderColor: 'rgba(255,107,0,0.42)', alignItems: 'center', justifyContent: 'center' },
  engineTextBlock: { flex: 1 },
  engineTitle: { color: '#f1f1f3', fontFamily: fonts.mono, fontWeight: '700', fontSize: 10, letterSpacing: 0.8 },
  engineSubtitle: { color: '#87888e', fontFamily: fonts.mono, fontSize: 6.5, letterSpacing: 0.5, marginTop: 4 },
  miniBars: { height: 30, flexDirection: 'row', alignItems: 'center', gap: 3, paddingRight: 4 },
  miniBar: { width: 3, borderRadius: 2, backgroundColor: colors.accent },
  ghostToast: { position: 'absolute', top: 90, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: '#1b1c1f', borderWidth: 1, borderColor: colors.accent },
  ghostToastText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.accent },
  missing: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', gap: 14 },
  missingText: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 2, color: colors.textFaint },
  missingBtn: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.accent },
  missingBtnText: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 1.5, color: colors.accent },
  cueWrap: { position: 'absolute', left: 24, right: 24, bottom: 96, alignItems: 'center' },
  cue: {
    fontFamily: fonts.bodyMedium,
    fontSize: 16,
    color: '#fff',
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.65)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    overflow: 'hidden',
  },
  ghostBanner: {
    position: 'absolute',
    top: 60,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.cyanSoft,
    borderWidth: 1,
    borderColor: colors.cyan,
  },
  ghostBannerText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.4, color: colors.cyan },
  edgeOverlay: {
    position: 'absolute',
    left: 18,
    top: '25%',
    bottom: '25%',
    alignItems: 'center',
    gap: 8,
  },
  edgeRight: { left: undefined, right: 18 },
  edgeTrack: {
    width: 5,
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 3,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  edgeFill: { width: 5, borderRadius: 3 },
  scrubOverlay: {
    position: 'absolute',
    top: '46%',
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.7)',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.md,
  },
  scrubText: { fontFamily: fonts.mono, fontSize: 18, color: colors.cyan, letterSpacing: 1 },
  errorTag: { position: 'absolute', top: 46, alignSelf: 'center', backgroundColor: colors.danger, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.sm },
  errorText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: '#fff' },
  noteTag: {
    position: 'absolute',
    top: 80,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(6, 7, 9, 0.92)',
    borderWidth: 1,
    borderColor: colors.cyan,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  noteText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.2, color: colors.cyan },
  hud: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'space-between' },
  hudInner: { flex: 1, justifyContent: 'space-between' },
  hudTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    backgroundColor: 'rgba(7,8,10,0.55)',
  },
  hudBtn: {
    minWidth: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(31,36,45,0.7)',
  },
  hudTitle: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.text },
  speedText: { fontFamily: fonts.mono, fontSize: 11, color: colors.accent },
  hudBottom: {
    paddingHorizontal: 14,
    paddingBottom: 10,
    gap: 10,
    backgroundColor: 'rgba(7,8,10,0.55)',
    paddingTop: 10,
  },
  timelineRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  time: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, width: 42, textAlign: 'center' },
  timelineTrack: { position: 'relative', flex: 1, height: 4, backgroundColor: colors.surfaceRaised, borderRadius: 2, overflow: 'visible' },
  timelineFill: { height: 4, backgroundColor: colors.accent },
  actionsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  actionText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 0.8, color: colors.textDim },
  syncValue: { fontFamily: fonts.mono, fontSize: 11, color: colors.cyan, minWidth: 46, textAlign: 'center' },
  actionSpacer: { flex: 1 },
  ghostAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cyan,
    backgroundColor: colors.cyanSoft,
  },
  ghostActionOn: { backgroundColor: colors.cyan },
  ghostActionText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, color: colors.cyan },
  gestureHint: {
    fontFamily: fonts.monoRegular,
    fontSize: 8,
    letterSpacing: 0.8,
    color: colors.textFaint,
    textAlign: 'center',
  },

  actionBtnOn: {
    borderColor: 'rgba(255,107,0,0.6)',
    backgroundColor: 'rgba(255,107,0,0.14)',
  },
  cueTranslated: {
    marginTop: 6,
    fontFamily: fonts.bodyBold,
    fontSize: 17,
    color: '#FF6B00',
    textAlign: 'center',
    textShadowColor: 'rgba(255,107,0,0.5)',
    textShadowRadius: 10,
    textShadowOffset: { width: 0, height: 0 },
  },
  liveCaptionWrap: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 120,
    alignItems: 'center',
    gap: 4,
  },
  liveCaptionMain: {
    fontFamily: fonts.bodyBold,
    fontSize: 17,
    color: '#FF6B00',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowRadius: 8,
    textShadowOffset: { width: 0, height: 2 },
  },
  liveCaptionSub: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowRadius: 8,
    textShadowOffset: { width: 0, height: 2 },
  },
});