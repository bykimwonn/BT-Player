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

## Audio pipeline

BT Player is an audio player. The former Video and Feed workspaces, Theater route,
video surface/engine, picture-in-picture controls, rolling offline-video pool,
video subscriptions and related native dependencies have been removed. Native
Media3 playback explicitly disables video tracks; audio playback, local music,
YouTube Music playlist import, audio identification, lyrics, DSP, caching and the
biometric audio Vault remain supported. During upgrade from an older build, the
app cancels the former pool's scheduled jobs and removes its app-owned offline
video files/database without touching the audio Vault.

- **Music** → `BTPlaybackService` (Media3 ExoPlayer in a `mediaPlayback`
  foreground service, `stopWithTask=false`); DSP attaches to its audio session.
- **Crossfade** is an equal-power volume envelope across the gapless boundary.
- **Musungo Force One protocol**: matching Bluetooth device names arm the locked
  Musungo Signature preset and the `MUSUNGO DSP TUNED` badge.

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
