# BT Player

A single unified media player for Android 13–15 (optimized for Xiaomi Redmi 14C /
HyperOS): music playback on a native audio engine, wrapped in a
**Tactile Cyber-Hardware** interface.

> Expo Prebuild (bare) project with a custom Kotlin native module — not an Expo Go app.

## Architecture

```
JS (Expo Router, zustand, Skia)
 ├─ src/app            routes: home / stage / settings / vault / dsp
 ├─ src/screens        music library and audio share sheet
 ├─ src/visualizer     single-surface Skia Stage (60 fps)
 ├─ src/stores         settings · player · library · vault · fft
 └─ src/native         typed bridge → bt-player-core
        ↓
Kotlin (modules/bt-player-core)
 ├─ BTPlaybackService     Media3 MediaSessionService, persistent audio FGS
 ├─ DspEngine             BassBoost → Virtualizer → LoudnessEnhancer → DynamicsProcessing
 │                          (10-band post-EQ, MBC stage, limiter −1.0 dB / 1 ms / 60 ms)
 ├─ VisualizerBridge      android.media.audiofx.Visualizer → 64 log bins, 0–255
 ├─ BluetoothProfileMonitor  named output detection + selected-device auto-play
 ├─ AntiKillEngine        battery / notifications / MIUI-HyperOS autostart status + Fix Now
 ├─ WaveformDecoder       MediaExtractor + MediaCodec PCM RMS → scrubber bars
 └─ PlaybackActionReceiver  notification transport actions
```

### Visualizer and bundle size

The Stage visualizer uses one Skia surface (SkSL shaders and Reanimated paths)
so FFT-driven graphics stay on the native UI rendering path. The unused WebGL
packages were removed to reduce the installed app and JavaScript bundle size.

## Audio pipeline

BT Player is an audio player. The former Video and Feed workspaces, Theater route,
video surface/engine, picture-in-picture controls, rolling offline-video pool,
video subscriptions and related native dependencies have been removed. Native
Media3 playback explicitly disables video tracks; audio playback, local music,
YouTube Music playlist import, lyrics, DSP, caching and the biometric audio Vault
remain supported. The unused on-device translation/download engine and microphone
song-identification pipeline have also been removed, including their native ML
models and settings. During upgrade from an older build, the
app cancels the former pool's scheduled jobs and removes its app-owned offline
video files/database without touching the audio Vault.

- **Music** → `BTPlaybackService` (Media3 ExoPlayer in a `mediaPlayback`
  foreground service, `stopWithTask=false`); DSP attaches to its audio session.
- **Crossfade** is an equal-power volume envelope across the gapless boundary.
- **Bluetooth auto-play**: only devices explicitly enabled in Settings resume the
  current queue or last session; connections never interrupt active playback.
- **Adaptive output profiles**: a new output gets a conservative speaker,
  Bluetooth, or wired profile keyed by its reported name and cached locally. The
  default EQ is Balanced + Bass, not a vendor-specific curve. No guessed online
  frequency-response data is applied to unknown devices.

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
