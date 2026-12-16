import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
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
import { fonts, radius } from '../theme';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const HUD_HIDE_MS = 2500;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Full-screen VLC-inspired video player with auto-hiding controls, fit modes,
 * edge brightness/volume gestures, horizontal seeking, subtitles and PiP.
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
  const [gestureIndicator, setGestureIndicator] = useState<{ kind: 'brightness' | 'volume'; value: number } | null>(null);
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

  const cycleFit = useCallback(() => {
    const modes = ['contain', 'cover', 'original'] as const;
    const next = modes[(modes.indexOf(contentFit) + 1) % modes.length];
    setContentFit(next);
    setSetting('pinchMode', next === 'cover' ? 'fill' : 'fit');
    bumpHud();
  }, [contentFit, setSetting, bumpHud]);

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
    });
    void btPlayer.videoGetVolume().then((v) => {
      volumeBase.value = v / 100;
    });
  }, [brightnessBase, volumeBase]);

  const showBrightness = (v: number) => {
    setGestureIndicator({ kind: 'brightness', value: Math.round(v * 100) });
  };
  const showVolume = (v: number) => {
    setGestureIndicator({ kind: 'volume', value: Math.round(v) });
  };
  const previewSeekBy = (seconds: number) => setScrubShown(seconds);
  const previewSeek = (x: number) => {
    if (durationSec <= 0 || timelineWidth <= 0) return;
    setScrubShown((Math.max(0, Math.min(timelineWidth, x)) / timelineWidth) * durationSec);
  };
  const setHudJs = (v: boolean) => {
    if (v) bumpHud();
    else setHud(false);
  };

  // VLC-style gestures: brightness left, volume right, horizontal seek center.
  const mode = useSharedValue<'idle' | 'brightness' | 'volume' | 'seek'>('idle');
  const startY = useSharedValue(0);
  const base = useSharedValue(0);
  const seekBase = useSharedValue(0);

  const edgePan = Gesture.Pan()
    .maxPointers(1)
    .activeOffsetX([-12, 12])
    .activeOffsetY([-12, 12])
    .onBegin((e) => {
      'worklet';
      if (e.x < width * 0.22) {
        mode.value = 'brightness';
        startY.value = e.y;
        base.value = brightnessBase.value;
      } else if (e.x > width * 0.78) {
        mode.value = 'volume';
        startY.value = e.y;
        base.value = volumeBase.value;
      } else {
        mode.value = 'seek';
        seekBase.value = positionSec;
      }
    })
    .onUpdate((e) => {
      'worklet';
      if (mode.value === 'brightness') {
        const delta = ((startY.value - e.y) / height) * 0.75;
        const next = Math.max(0.02, Math.min(1, base.value + delta));
        brightnessBase.value = next;
        runOnJS(showBrightness)(next);
      } else if (mode.value === 'volume') {
        const delta = ((startY.value - e.y) / height) * 1.2;
        const next = Math.max(0, Math.min(1, base.value + delta));
        volumeBase.value = next;
        runOnJS(showVolume)(Math.round(next * 100));
      } else if (mode.value === 'seek' && Math.abs(e.translationX) >= Math.abs(e.translationY)) {
        const delta = (e.translationX / width) * Math.max(10, durationSec);
        const target = Math.max(0, Math.min(durationSec || Infinity, seekBase.value + delta));
        runOnJS(previewSeekBy)(target);
      }
    })
    .onEnd((e) => {
      'worklet';
      if (mode.value === 'brightness') {
        runOnJS(applyBrightness)(brightnessBase.value);
      } else if (mode.value === 'volume') {
        runOnJS(applyVolume)(volumeBase.value * 100);
      } else if (mode.value === 'seek' && Math.abs(e.translationX) >= Math.abs(e.translationY)) {
        const delta = (e.translationX / width) * Math.max(10, durationSec);
        const target = Math.max(0, Math.min(durationSec || Infinity, seekBase.value + delta));
        runOnJS(seekTo)(target);
      } else if (mode.value === 'seek') {
        runOnJS(setScrubShown)(null);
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

  useEffect(() => {
    if (!gestureIndicator) return;
    const timer = setTimeout(() => setGestureIndicator(null), 700);
    return () => clearTimeout(timer);
  }, [gestureIndicator]);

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
      <GestureDetector gesture={composed}>
        <Animated.View style={[styles.videoLayer, zoomStyle]}>
          <BtVideoView
            active
            style={StyleSheet.absoluteFill}
            contentFit={contentFit}
            rotation={rotation}
          />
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
      </GestureDetector>

      <SafeAreaView edges={['top', 'bottom']} pointerEvents="box-none" style={styles.hudOverlay}>
        <Animated.View pointerEvents={hud ? 'box-none' : 'none'} style={[styles.hud, scrimStyle]}>
          <View style={styles.topBar}>
            <Pressable style={styles.hudButton} onPress={() => router.back()} accessibilityLabel="Back">
              <Ionicons name="arrow-back" size={23} color="#fff" />
            </Pressable>
            <View style={styles.titleBlock}>
              <Text numberOfLines={1} style={styles.titleText}>{item.title}</Text>
              <Text numberOfLines={1} style={styles.titleSub}>{item.uri.split('/').pop()?.split('?')[0] ?? 'Video'}</Text>
            </View>
            <Pressable style={styles.hudButton} onPress={() => setRotation((r) => (r + 90) % 360)} accessibilityLabel="Rotate video">
              <Ionicons name="sync-outline" size={20} color="#fff" />
            </Pressable>
            <Pressable
              style={styles.hudButton}
              onPress={() => { bumpHud(); setMenuOpen((open) => !open); }}
              accessibilityLabel="More video options"
            >
              <Ionicons name={menuOpen ? 'close' : 'ellipsis-vertical'} size={20} color="#fff" />
            </Pressable>
          </View>

          <View style={styles.centerControls} pointerEvents="box-none">
            <Pressable style={styles.transportButton} onPress={previousVideo} accessibilityLabel="Previous video">
              <Ionicons name="play-skip-back" size={30} color="#fff" />
            </Pressable>
            <Pressable style={styles.playButton} onPress={togglePlay} accessibilityLabel={playing ? 'Pause' : 'Play'}>
              <Ionicons name={playing ? 'pause' : 'play'} size={34} color="#fff" />
            </Pressable>
            <Pressable style={styles.transportButton} onPress={nextVideo} accessibilityLabel="Next video">
              <Ionicons name="play-skip-forward" size={30} color="#fff" />
            </Pressable>
          </View>

          <View style={styles.bottomPanel}>
            <View style={styles.timelineRow}>
              <Text style={styles.timeText}>{fmtSec(scrubShown ?? positionSec)}</Text>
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
              <Text style={styles.timeText}>{fmtSec(durationSec)}</Text>
            </View>
            <View style={styles.toolsRow}>
              <Pressable style={styles.toolButton} onPress={() => void cycleAudioTrack()}>
                <Ionicons name="musical-notes-outline" size={19} color="#fff" />
                <Text style={styles.toolLabel}>AUDIO</Text>
              </Pressable>
              <Pressable style={styles.toolButton} onPress={cycleFit}>
                <Ionicons name="scan-outline" size={19} color="#fff" />
                <Text style={styles.toolLabel}>{contentFit === 'contain' ? 'FIT' : contentFit === 'cover' ? 'CROP' : 'ORIGINAL'}</Text>
              </Pressable>
              <Pressable style={styles.toolButton} onPress={() => void loadSubtitles()}>
                <Ionicons name="chatbox-ellipses-outline" size={19} color="#fff" />
                <Text style={styles.toolLabel}>SUBS</Text>
              </Pressable>
              <Pressable style={styles.toolButton} onPress={pickSpeed}>
                <Ionicons name="speedometer-outline" size={19} color="#fff" />
                <Text style={styles.toolLabel}>{rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×</Text>
              </Pressable>
              <Pressable style={styles.toolButton} onPress={() => void togglePip()}>
                <Ionicons name="open-outline" size={19} color="#fff" />
                <Text style={styles.toolLabel}>PIP</Text>
              </Pressable>
            </View>
          </View>
        </Animated.View>

        {menuOpen ? (
          <>
            <Pressable style={styles.menuBackdrop} onPress={() => setMenuOpen(false)} />
            <ScrollView style={styles.moreMenu} contentContainerStyle={styles.menuContent} showsVerticalScrollIndicator={false}>
              <Text style={styles.menuTitle}>PLAYBACK OPTIONS</Text>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(cycleFit)}>
                <Ionicons name="resize-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Screen fit · {contentFit === 'contain' ? 'Best fit' : contentFit === 'cover' ? 'Fill / crop' : 'Original size'}</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => setRotation((r) => (r + 90) % 360))}>
                <Ionicons name="phone-portrait-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Rotate video · {rotation}°</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void cycleAudioTrack())}>
                <Ionicons name="musical-notes-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Audio track</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void loadSubtitles())}>
                <Ionicons name="document-text-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Load subtitles</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(pickSpeed)}>
                <Ionicons name="speedometer-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Playback speed · {rate.toFixed(2)}×</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => setSetting('translateEnabled', !translateOn))}>
                <Ionicons name="language-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>{translateOn ? 'Turn translation off' : 'Translate captions'}</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void togglePip())}>
                <Ionicons name="open-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Picture in picture</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(doGhost)}>
                <Ionicons name="headset-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>{ghostActive ? 'Return to video' : 'Play audio in background'}</Text>
              </Pressable>
              <Pressable style={styles.menuItem} onPress={() => chooseMenu(() => void playAsMusic())}>
                <Ionicons name="musical-note-outline" size={19} color="#fff" />
                <Text style={styles.menuItemText}>Open audio-only mode</Text>
              </Pressable>
              <View style={styles.syncRow}>
                <Text style={styles.syncLabel}>Subtitle delay</Text>
                <Pressable style={styles.syncButton} onPress={() => adjustSync(-0.1)}><Text style={styles.syncButtonText}>−</Text></Pressable>
                <Text style={styles.syncValue}>{subtitleSync.toFixed(1)}s</Text>
                <Pressable style={styles.syncButton} onPress={() => adjustSync(0.1)}><Text style={styles.syncButtonText}>+</Text></Pressable>
              </View>
            </ScrollView>
          </>
        ) : null}
      </SafeAreaView>

      {gestureIndicator ? (
        <View style={styles.gestureToast} pointerEvents="none">
          <Ionicons name={gestureIndicator.kind === 'brightness' ? 'sunny' : 'volume-high'} size={21} color="#fff" />
          <View style={styles.toastTrack}><View style={[styles.toastFill, { width: `${gestureIndicator.value}%` }]} /></View>
          <Text style={styles.toastPercent}>{gestureIndicator.value}%</Text>
        </View>
      ) : null}
      {ghostActive ? <View style={styles.ghostToast} pointerEvents="none"><Ionicons name="headset" size={15} color="#fff" /><Text style={styles.ghostToastText}>AUDIO PLAYING IN BACKGROUND</Text></View> : null}
      {scrubShown != null ? <View style={styles.scrubOverlay} pointerEvents="none"><Text style={styles.scrubText}>{fmtSec(scrubShown)}</Text></View> : null}
      {error ? <View style={styles.errorTag} pointerEvents="none"><Text style={styles.errorText}>{error}</Text></View> : null}
      {bgNote ? <View style={styles.noteTag} pointerEvents="none"><Ionicons name="musical-notes" size={14} color="#fff" /><Text style={styles.noteText}>{bgNote}</Text></View> : null}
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
  root: { flex: 1, backgroundColor: '#000', overflow: 'hidden' },
  videoLayer: { ...StyleSheet.absoluteFill, backgroundColor: '#000', overflow: 'hidden' },
  hudOverlay: { ...StyleSheet.absoluteFill, zIndex: 2 },
  hud: { flex: 1, justifyContent: 'space-between' },
  topBar: {
    minHeight: 58,
    paddingHorizontal: 12,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  hudButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30,30,30,0.76)',
  },
  titleBlock: { flex: 1, minWidth: 0 },
  titleText: { fontFamily: fonts.bodyMedium, fontSize: 16, color: '#fff' },
  titleSub: { marginTop: 2, fontFamily: fonts.body, fontSize: 11, color: 'rgba(255,255,255,0.68)' },
  centerControls: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 30 },
  transportButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  playButton: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.58)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.75)',
  },
  bottomPanel: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10, backgroundColor: 'rgba(0,0,0,0.72)' },
  timelineRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 34 },
  timeText: { minWidth: 42, fontFamily: fonts.monoRegular, fontSize: 12, color: '#fff', textAlign: 'center' },
  seekBarHitbox: { flex: 1, height: 30, justifyContent: 'center', paddingHorizontal: 1 },
  timelineTrack: { position: 'relative', width: '100%', height: 3, backgroundColor: 'rgba(255,255,255,0.48)', borderRadius: 2, overflow: 'visible' },
  timelineFill: { height: 3, backgroundColor: '#ff7a00', borderRadius: 2 },
  timelineThumb: { position: 'absolute', top: -5, width: 13, height: 13, marginLeft: -6, borderRadius: 7, backgroundColor: '#ff7a00', elevation: 2 },
  toolsRow: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', marginTop: 4 },
  toolButton: { minWidth: 52, minHeight: 48, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 3 },
  toolLabel: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 0.3, color: 'rgba(255,255,255,0.82)' },
  menuBackdrop: { ...StyleSheet.absoluteFill, zIndex: 4, backgroundColor: 'rgba(0,0,0,0.34)' },
  moreMenu: {
    position: 'absolute',
    zIndex: 5,
    top: 58,
    right: 10,
    width: 300,
    maxWidth: '94%',
    maxHeight: '84%',
    borderRadius: 12,
    backgroundColor: '#202124',
    elevation: 12,
  },
  menuContent: { paddingHorizontal: 12, paddingVertical: 10 },
  menuTitle: { paddingHorizontal: 8, paddingVertical: 8, fontFamily: fonts.bodyMedium, fontSize: 13, color: '#ff8a00' },
  menuItem: { minHeight: 46, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.12)' },
  menuItemText: { flex: 1, fontFamily: fonts.body, fontSize: 14, color: '#f4f4f4' },
  syncRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.12)' },
  syncLabel: { flex: 1, fontFamily: fonts.body, fontSize: 13, color: '#f4f4f4' },
  syncButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.12)' },
  syncButtonText: { fontFamily: fonts.bodyMedium, fontSize: 20, color: '#fff' },
  syncValue: { minWidth: 42, fontFamily: fonts.monoRegular, fontSize: 12, color: '#fff', textAlign: 'center' },
  gestureToast: {
    position: 'absolute',
    zIndex: 10,
    top: '44%',
    alignSelf: 'center',
    width: 190,
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.78)',
  },
  toastTrack: { flex: 1, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.4)', overflow: 'hidden' },
  toastFill: { height: 4, backgroundColor: '#ff7a00' },
  toastPercent: { minWidth: 36, fontFamily: fonts.monoRegular, fontSize: 12, color: '#fff', textAlign: 'right' },
  ghostToast: { position: 'absolute', zIndex: 8, top: '14%', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 13, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: 'rgba(0,0,0,0.74)' },
  ghostToastText: { fontFamily: fonts.bodyMedium, fontSize: 12, color: '#fff' },
  missing: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 14 },
  missingText: { fontFamily: fonts.bodyMedium, fontSize: 16, color: '#fff' },
  missingBtn: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8, backgroundColor: '#272727' },
  missingBtnText: { fontFamily: fonts.bodyMedium, fontSize: 14, color: '#fff' },
  cueWrap: { position: 'absolute', left: 24, right: 24, bottom: 110, alignItems: 'center' },
  cue: { fontFamily: fonts.bodyMedium, fontSize: 19, color: '#fff', textAlign: 'center', backgroundColor: 'rgba(0,0,0,0.64)', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 4, overflow: 'hidden' },
  cueTranslated: { marginTop: 5, fontFamily: fonts.bodyBold, fontSize: 18, color: '#ff8a00', textAlign: 'center', textShadowColor: '#000', textShadowRadius: 5 },
  liveCaptionWrap: { position: 'absolute', left: 24, right: 24, bottom: 110, alignItems: 'center', gap: 4 },
  liveCaptionMain: { fontFamily: fonts.bodyBold, fontSize: 19, color: '#ff8a00', textAlign: 'center', textShadowColor: '#000', textShadowRadius: 7 },
  liveCaptionSub: { fontFamily: fonts.body, fontSize: 15, color: '#fff', textAlign: 'center', textShadowColor: '#000', textShadowRadius: 7 },
  scrubOverlay: { position: 'absolute', zIndex: 9, top: '45%', alignSelf: 'center', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.78)' },
  scrubText: { fontFamily: fonts.monoRegular, fontSize: 20, color: '#fff' },
  errorTag: { position: 'absolute', zIndex: 11, top: '12%', alignSelf: 'center', paddingHorizontal: 13, paddingVertical: 8, borderRadius: 8, backgroundColor: 'rgba(180,30,30,0.9)' },
  errorText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: '#fff' },
  noteTag: { position: 'absolute', zIndex: 11, top: '17%', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.78)' },
  noteText: { fontFamily: fonts.bodyMedium, fontSize: 12, color: '#fff' },
});
