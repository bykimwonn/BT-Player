import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as ScreenOrientation from 'expo-screen-orientation';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  FadeIn,
  FadeOut,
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
import { setPipOwner, getPipOwner } from '../hooks/useEngine';
import { enterGhostMode, exitGhostMode, playAudioQueue } from '../hooks/useEngine';
import { resolveStreamUrl } from '../services/streamResolver';
import { parseSubtitles, type Cue } from '../services/subtitles';
import { fetchEnglishSubs } from '../services/autoSubs';
import { translateCached, useLiveCaptions, prepareTranslation, targetLang } from '../services/translate';
import { colors, fonts, radius } from '../theme';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const HUD_HIDE_MS = 2500;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Gesture Video Theater — auto-hiding HUD (2.5 s), edge brightness/volume
 * swipes, centre scrub, double-tap seek, hold-to-2.0×, pinch zoom,
 * subtitles with ±5.0 s sync, speed 0.5–2.0×, native PiP and Ghost Mode.
 */
export default function TheaterScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ index?: string }>();
  const { width, height } = useWindowDimensions();

  const queue = useVideo((s) => s.queue);
  const ghostActive = useVideo((s) => s.ghostActive);
  const ghostPositionMs = useVideo((s) => s.ghostPositionMs);
  const speed = useSettings((s) => s.defaultSpeed);
  const seekStep = useSettings((s) => s.doubleTapSeekSec);
  const pinchMode = useSettings((s) => s.pinchMode);
  const setSetting = useSettings((s) => s.set);

  const startIndex = Math.max(0, Math.min(queue.length - 1, Number(params.index ?? 0)));
  const item = queue[startIndex];

  const [hud, setHud] = useState(true);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [rate, setRate] = useState(speed);
  const [contentFit, setContentFit] = useState<'contain' | 'cover'>(pinchMode === 'fill' ? 'cover' : 'contain');
  const [rotation, setRotation] = useState(0);
  const [videoSize, setVideoSize] = useState({ width: 0, height: 0, rotationDegrees: 0, pixelRatio: 1 });
  const lastAutoOrientation = useRef<'portrait' | 'landscape' | null>(null);
  const [brightnessDelta, setBrightnessDelta] = useState<number | null>(null);
  const [volumeShown, setVolumeShown] = useState<number | null>(null);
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
    () => createTheaterPlayer(item?.uri ?? '', true, speed),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [item?.uri]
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
      player.addListener('timeUpdate', (e) => {
        setPositionSec(e.currentTime);
        const d = player.duration;
        if (Number.isFinite(d)) setDurationSec(d);
      }),
      player.addListener('statusChange', ({ status }) => {
        if (status === 'readyToPlay') {
          const d = player.duration;
          if (Number.isFinite(d)) setDurationSec(d);
        }
      }),
      player.addListener('playToEnd', () => {
        if (startIndex + 1 < queue.length) {
          player.replace(queue[startIndex + 1].uri);
          player.play();
        }
      }),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [player, queue, startIndex]);

  useEffect(() => {
    const sizeSub = player.addListener('videoSizeChange', (size) => {
      setVideoSize({
        width: Number(size.width) || 0,
        height: Number(size.height) || 0,
        rotationDegrees: Number(size.rotationDegrees) || 0,
        pixelRatio: Number(size.pixelRatio) > 0 ? Number(size.pixelRatio) : 1,
      });
    });
    const size = player.videoSize;
    setVideoSize(size);
    return () => sizeSub.remove();
  }, [player]);

  // Local/streamed media dimensions plus container rotation determine the
  // display orientation. Lock the fullscreen Theater activity to that shape
  // so FIT letterboxing uses the actual landscape/portrait viewport.
  useEffect(() => {
    if (videoSize.width <= 0 || videoSize.height <= 0) return;
    const totalRotation = (videoSize.rotationDegrees + rotation + 360) % 360;
    const transposed = totalRotation === 90 || totalRotation === 270;
    const displayWidth = (transposed ? videoSize.height : videoSize.width) * videoSize.pixelRatio;
    const displayHeight = transposed ? videoSize.width : videoSize.height;
    const next = displayWidth > displayHeight ? 'landscape' : 'portrait';
    if (lastAutoOrientation.current === next) return;
    lastAutoOrientation.current = next;
    void ScreenOrientation.lockAsync(
      next === 'landscape'
        ? ScreenOrientation.OrientationLock.LANDSCAPE
        : ScreenOrientation.OrientationLock.PORTRAIT
    ).catch((error) => console.warn('[Theater] orientation lock failed', error));
  }, [videoSize, rotation]);

  useEffect(() => () => {
    lastAutoOrientation.current = null;
    void ScreenOrientation.unlockAsync().catch(() => {});
  }, []);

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

  const seekBy = useCallback(
    (deltaSec: number) => {
      const next = Math.max(0, Math.min(durationSec || Infinity, positionSec + deltaSec));
      player.currentTime = next;
      setPositionSec(next);
      bumpHud();
    },
    [player, positionSec, durationSec, bumpHud]
  );

  const togglePlay = useCallback(() => {
    if (player.playing) player.pause();
    else player.play();
    bumpHud();
  }, [player, bumpHud]);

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
    });
    void btPlayer.getVolume().then((v) => {
      volumeBase.value = v / 100;
    });
  }, [brightnessBase, volumeBase]);

  const showBrightness = (v: number) => setBrightnessDelta(v);
  const showVolume = (v: number) => setVolumeShown(v);
  const showScrub = (v: number | null) => setScrubShown(v);
  const setHudJs = (v: boolean) => setHud(v);

  // NOTE: shared values captured by edgePan worklets MUST be declared before
  // the gesture — reanimated snapshots the closure at creation time, and a
  // later `const` would be undefined inside the worklet (crash: "Cannot set
  // property 'value' of undefined").
  const mode = useSharedValue<'idle' | 'brightness' | 'volume' | 'scrub'>('idle');
  const startY = useSharedValue(0);
  const startX = useSharedValue(0);
  const base = useSharedValue(0);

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
        mode.value = 'scrub';
        startX.value = e.x;
        base.value = positionSec;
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
        const delta = ((startY.value - e.y) / height) * 1.5;
        const next = Math.max(0, Math.min(1.5, base.value + delta));
        volumeBase.value = next;
        runOnJS(showVolume)(Math.round(next * 100));
      } else {
        const deltaSec = ((e.x - startX.value) / width) * Math.max(10, durationSec);
        const next = Math.max(0, Math.min(durationSec || Infinity, base.value + deltaSec));
        runOnJS(showScrub)(next);
      }
    })
    .onEnd(() => {
      'worklet';
      if (mode.value === 'brightness') {
        runOnJS(applyBrightness)(brightnessBase.value);
      } else if (mode.value === 'volume') {
        runOnJS(applyVolume)(volumeBase.value * 100);
      } else if (mode.value === 'scrub') {
        runOnJS(applyScrub)(null);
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
    setBrightnessDelta(null);
  };
  const applyVolume = async (v: number) => {
    btPlayer.setVolume(Math.max(0, Math.min(150, v)));
    setVolumeShown(null);
  };
  const applyScrub = (_: number | null) => {
    if (scrubTarget.value != null) player.currentTime = scrubTarget.value;
    setScrubShown(null);
  };
  const scrubTarget = useSharedValue<number | null>(null);

  useEffect(() => {
    scrubTarget.value = scrubShown;
  }, [scrubShown, scrubTarget]);

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e) => {
      'worklet';
      if (e.x < width / 3) runOnJS(seekBy)(-seekStep);
      else if (e.x > (width * 2) / 3) runOnJS(seekBy)(seekStep);
      else runOnJS(togglePlay)();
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

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <GestureDetector gesture={composed}>
        <View style={StyleSheet.absoluteFill}>
          <Animated.View style={[StyleSheet.absoluteFill, zoomStyle]}>
            <BtVideoView
              active
              style={StyleSheet.absoluteFill}
              contentFit={contentFit}
              rotation={rotation}
            />
          </Animated.View>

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
              {liveCaption.translated ? (
                <Text style={styles.liveCaptionMain}>{liveCaption.translated}</Text>
              ) : null}
              {liveCaption.translated && liveCaption.original ? (
                <Text style={styles.liveCaptionSub}>{liveCaption.original}</Text>
              ) : (
                <Text style={styles.liveCaptionMain}>{liveCaption.original}</Text>
              )}
            </View>
          ) : null}

          {ghostActive ? (
            <View style={styles.ghostBanner} pointerEvents="none">
              <Ionicons name="headset" size={13} color={colors.cyan} />
              <Text style={styles.ghostBannerText}>GHOST MODE — AUDIO ONLY</Text>
            </View>
          ) : null}

          {brightnessDelta != null ? (
            <View style={styles.edgeOverlay} pointerEvents="none">
              <Ionicons name="sunny" size={18} color={colors.warn} />
              <View style={styles.edgeTrack}>
                <View style={[styles.edgeFill, { height: `${brightnessDelta * 100}%`, backgroundColor: colors.warn }]} />
              </View>
            </View>
          ) : null}
          {volumeShown != null ? (
            <View style={[styles.edgeOverlay, styles.edgeRight]} pointerEvents="none">
              <Ionicons name="volume-high" size={18} color={colors.cyan} />
              <View style={styles.edgeTrack}>
                <View style={[styles.edgeFill, { height: `${Math.min(100, volumeShown)}%`, backgroundColor: colors.cyan }]} />
              </View>
            </View>
          ) : null}
          {scrubShown != null ? (
            <View style={styles.scrubOverlay} pointerEvents="none">
              <Text style={styles.scrubText}>{fmtSec(scrubShown)}</Text>
            </View>
          ) : null}
          {error ? (
            <View style={styles.errorTag} pointerEvents="none">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          {bgNote ? (
            <View style={styles.noteTag} pointerEvents="none">
              <Ionicons name="musical-notes" size={13} color={colors.cyan} />
              <Text style={styles.noteText}>{bgNote}</Text>
            </View>
          ) : null}
        </View>
      </GestureDetector>

      {/* HUD */}
      <Animated.View
        entering={FadeIn}
        exiting={FadeOut}
        pointerEvents={hud ? 'box-none' : 'none'}
        style={[styles.hud, scrimStyle]}
      >
        <SafeAreaView edges={['top', 'bottom']} style={styles.hudInner}>
          <View style={styles.hudTop}>
            <Pressable style={styles.hudBtn} onPress={() => router.back()} hitSlop={10}>
              <Ionicons name="chevron-back" size={22} color={colors.text} />
            </Pressable>
            <Text numberOfLines={1} style={styles.hudTitle}>
              {item.title}
            </Text>
            <Pressable style={styles.hudBtn} onPress={() => void togglePip()} hitSlop={10}>
              <Ionicons name="pie-chart-outline" size={18} color={colors.text} />
            </Pressable>
            <Pressable style={styles.hudBtn} onPress={() => void loadSubtitles()} hitSlop={10}>
              <Ionicons name="documents-outline" size={18} color={colors.text} />
            </Pressable>
            <Pressable style={styles.hudBtn} onPress={() => void cycleAudioTrack()} hitSlop={10}>
              <Ionicons name="musical-notes-outline" size={18} color={colors.text} />
            </Pressable>
            <Pressable style={styles.hudBtn} onPress={() => void playAsMusic()} hitSlop={10}>
              <Ionicons
                name="headset-outline"
                size={18}
                color={bgNote ? colors.cyan : colors.text}
              />
            </Pressable>
            <Pressable style={styles.hudBtn} onPress={pickSpeed} hitSlop={10}>
              <Text style={styles.speedText}>{rate.toFixed(2)}×</Text>
            </Pressable>
            <Pressable
              style={styles.hudBtn}
              hitSlop={10}
              onPress={() => {
                const next = contentFit === 'contain' ? 'cover' : 'contain';
                setContentFit(next);
                setSetting('pinchMode', next === 'cover' ? 'fill' : 'fit');
              }}
            >
              <Text style={styles.speedText}>{contentFit === 'contain' ? 'FIT' : 'FILL'}</Text>
            </Pressable>
            <Pressable
              style={styles.hudBtn}
              hitSlop={10}
              onPress={() => setRotation((r) => (r + 90) % 360)}
            >
              <Text style={styles.speedText}>{rotation}°</Text>
            </Pressable>
          </View>

          <View style={styles.hudBottom}>
            <View style={styles.timelineRow}>
              <Text style={styles.time}>{fmtSec(positionSec)}</Text>
              <View style={styles.timelineTrack}>
                <View
                  style={[
                    styles.timelineFill,
                    { width: `${durationSec > 0 ? (positionSec / durationSec) * 100 : 0}%` },
                  ]}
                />
              </View>
              <Text style={styles.time}>{fmtSec(durationSec)}</Text>
            </View>

            <View style={styles.actionsRow}>
              <Pressable style={styles.actionBtn} onPress={() => adjustSync(-0.1)}>
                <Text style={styles.actionText}>SYNC −0.1</Text>
              </Pressable>
              <Text style={styles.syncValue}>{subtitleSync > 0 ? `+${subtitleSync.toFixed(1)}` : subtitleSync.toFixed(1)}s</Text>
              <Pressable style={styles.actionBtn} onPress={() => adjustSync(0.1)}>
                <Text style={styles.actionText}>SYNC +0.1</Text>
              </Pressable>

              <Pressable
                style={[styles.actionBtn, translateOn && styles.actionBtnOn]}
                onPress={() => setSetting('translateEnabled', !translateOn)}
              >
                <Text style={[styles.actionText, translateOn && { color: colors.accent }]}>
                  TRANSLATE → EN
                </Text>
              </Pressable>

              <View style={styles.actionSpacer} />

              <Pressable
                style={[styles.ghostAction, ghostActive && styles.ghostActionOn]}
                onPress={doGhost}
              >
                <Ionicons name="headset-outline" size={15} color={ghostActive ? colors.bg : colors.cyan} />
                <Text style={[styles.ghostActionText, ghostActive && { color: colors.bg }]}>
                  {ghostActive ? 'RETURN TO VIDEO' : 'GHOST MODE'}
                </Text>
              </Pressable>
            </View>
            <Text style={styles.gestureHint}>
              EDGES: BRIGHTNESS / VOLUME · DOUBLE-TAP: ±{seekStep}s · HOLD: 2.0× · PINCH: ZOOM
            </Text>
          </View>
        </SafeAreaView>
      </Animated.View>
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
  root: { flex: 1, backgroundColor: '#000' },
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
  timelineTrack: { flex: 1, height: 4, backgroundColor: colors.surfaceRaised, borderRadius: 2, overflow: 'hidden' },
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