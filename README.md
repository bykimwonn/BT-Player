# BT Player

A single unified media player for Android 13–15 (optimized for Xiaomi Redmi 14C /
HyperOS): music, video and a vertical feed on one native engine, wrapped in a
**Tactile Cyber-Hardware** interface.

> Expo Prebuild (bare) project with a custom Kotlin native module — not an Expo Go app.

## Architecture

```
JS (Expo Router, zustand, Skia)
 ├─ src/app            routes: home / stage / theater / settings / vault / dsp
 ├─ src/screens        MUSIC · VIDEO · FEED workspaces, share sheet
 ├─ src/visualizer     single-surface Skia Stage (60 fps)
 ├─ src/stores         settings · player · library · video · feed · vault · fft
 └─ src/native         typed bridge → bt-player-core
        ↓
Kotlin (modules/bt-player-core)
 ├─ BTPlaybackService     Media3 MediaSessionService, persistent FGS, dual-queue audio
 ├─ DspEngine             BassBoost → Virtualizer → LoudnessEnhancer → DynamicsProcessing
 │                          (10-band post-EQ, MBC stage, limiter −1.0 dB / 1 ms / 60 ms)
 ├─ VisualizerBridge      android.media.audiofx.Visualizer → 64 log bins, 0–255
 ├─ BluetoothProfileMonitor  Musungo / Force One / Cicada / Nesty auto-profile
 ├─ AntiKillEngine        battery / notifications / MIUI-HyperOS autostart status + Fix Now
 ├─ WaveformDecoder       MediaExtractor + MediaCodec PCM RMS → scrubber bars
 └─ PlaybackActionReceiver  notification transport actions
```

### Why no three.js / expo-gl?

The spec called for a 60 fps FFT-driven 3D visualizer. The Stage is rendered as
**one Skia surface** (SkSL runtime shaders + Reanimated-driven paths) instead of a
separate WebGL layer: a single composited surface avoids the texture hand-off
between `expo-gl` and React Native views that costs frames on budget hardware
(Redmi 14C), keeps the disc/terrain/ribbon/VU on the same vsync clock as the UI,
and lets FFT uniforms update without re-rendering React. `expo-gl` and `three`
remain installed but are intentionally unused by the visualizer.

### Offline Vault downloads

The Vault is integrated into the existing `bt-player-core` native module; it does not replace the Expo app or other playback features. Room now owns the existing `rolling_feed_pool.db` schema, with a 1→2 migration that preserves saved rows and adds progress/error fields. A Room DAO provides the unique media-key queue and statistics; OkHttp performs one-at-a-time downloads through a unique WorkManager job with transient-error backoff and interrupted-row recovery.

Offline downloads require a configured HTTPS Stream resolver. Its `/feed?topic=...` response uses `{ items: [{ id, url, title, creator, topic, durationMs }] }`; `url` must be an authorized direct HTTPS `.mp4` URL. The app rejects YouTube watch/player URLs and `googlevideo` hosts, checks the response content type and MP4 `ftyp` signature before marking the item READY, and never scrapes or extracts YouTube streams for the Vault. Configure this under **Settings → Stream resolver URL**. Without a resolver that supplies direct MP4 URLs, the online YouTube/WebView feed still works, but the Vault will not download its items.

## Audio pipeline

- **Music / Ghost Mode** → `BTPlaybackService` (Media3 ExoPlayer in a
  `mediaPlayback` foreground service, `stopWithTask=false`). DSP attaches to the
  player's own audio session.
- **Video / Feed** → `expo-video`; DSP attaches to the output-mix session (0) so
  both workspaces share one EQ/limiter chain. The Visualizer always reads the
  output mix.
- **Ghost Mode** pauses `expo-video` at the current position and hands the same
  URI + position to the native service; *Return to Video* reverses it.
- **Crossfade** is an equal-power volume envelope across the gapless boundary
  (single player — a dual-player swap would break the MediaSession runtime).
- **Musungo Force One protocol**: matching Bluetooth device names arm the locked
  Musungo Signature preset (Sub-Bass 40 %, Widener 40 %) and the
  `MUSUNGO DSP TUNED` badge.

## Build (GitHub Actions)

`.github/workflows/android-release.yml` runs typecheck → `expo prebuild` →
`gradlew assembleRelease` and uploads the APK artifact.

Release signing uses a `credentials.json` written next to `android/`. Configure
these repository secrets for a signed build:

| Secret | Content |
| --- | --- |
| `RELEASE_KEYSTORE_BASE64` | base64-encoded `.keystore` file |
| `RELEASE_KEYSTORE_PASSWORD` | keystore password |
| `RELEASE_KEY_ALIAS` | key alias |
| `RELEASE_KEY_PASSWORD` | key password |

Without secrets the workflow still produces a release APK (debug-key signed).

## Local commands

```bash
npm ci                 # .npmrc sets legacy-peer-deps
npx tsc --noEmit       # typecheck gate
npx eslint .           # lint gate (eslint-config-expo 58)
npx expo prebuild -p android   # regenerate android/ (never hand-edit it)
```

Native Android compilation requires a JDK/SDK — CI only for this repo.

## Layout

- `app.json` + `plugins/withBTPlayerAndroid.js` — permissions (maxSdk variants),
  `BTPlaybackService` declaration, `ACTION_SEND` text/plain intent filter,
  Picture-in-Picture. Never edit `android/` by hand.
- `modules/bt-player-core/` — local Expo module (Kotlin + TS entry).
- `src/` — all TypeScript UI, stores, services and the Skia visualizer.
- `.github/workflows/android-release.yml` — signed `assembleRelease` APK.
