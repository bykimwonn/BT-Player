/**
 * withBTPlayerAndroid — Expo config plugin for BT Player.
 *
 * Applies the native manifest requirements that `app.json.android.permissions`
 * cannot express (maxSdkVersion variants, the playback service declaration,
 * the shared-text intent filter and the module manifest wiring).
 */
const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withMainActivity,
  withAndroidStyles,
  withDangerousMod,
  AndroidConfig,
} = require('@expo/config-plugins');

const PERMISSIONS_WITH_MAX_SDK = {
  'android.permission.READ_EXTERNAL_STORAGE': 32,
  'android.permission.WRITE_EXTERNAL_STORAGE': 29,
};

/** Permissions that must only be requested on specific API levels. */
function applyMaxSdkPermissions(manifest) {
  for (const perm of manifest.manifest['uses-permission'] ?? []) {
    const name = perm.$['android:name'];
    const maxSdk = PERMISSIONS_WITH_MAX_SDK[name];
    if (maxSdk !== undefined) {
      perm.$['android:maxSdkVersion'] = String(maxSdk);
    }
  }
}

/**
 * Declares the persistent MediaSessionService used for unified audio playback,
 * crossfade handoff and Ghost Mode.
 */
function declarePlaybackService(manifest) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  app.service = app.service ?? [];

  const SERVICE_NAME = 'com.btplayer.core.BTPlaybackService';
  const exists = app.service.some((s) => s.$['android:name'] === SERVICE_NAME);
  if (!exists) {
    app.service.push({
      $: {
        'android:name': SERVICE_NAME,
        'android:exported': 'false',
        'android:foregroundServiceType': 'mediaPlayback',
        'android:stopWithTask': 'false',
      },
      'intent-filter': [
        {
          action: [{ $: { 'android:name': 'androidx.media3.session.MediaSessionService' } }],
        },
      ],
    });
  }
}

/**
 * Wires the MainActivity so ACTION_SEND text/plain (TikTok / YouTube /
 * Instagram / Facebook / X) opens BT Player with the payload available to the
 * native module's intent listener.
 */
function addShareIntentFilter(manifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  activity['intent-filter'] = activity['intent-filter'] ?? [];

  const alreadyThere = activity['intent-filter'].some((filter) =>
    (filter.action ?? []).some((a) => a.$['android:name'] === 'android.intent.action.SEND') &&
    (filter.category ?? []).some((c) => c.$['android:name'] === 'android.intent.category.DEFAULT')
  );
  if (alreadyThere) return;

  activity['intent-filter'].push({
    action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
    category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
    data: [{ $: { 'android:mimeType': 'text/plain' } }],
  });
}

/** Native PiP support flag on the launcher activity. */
function enablePictureInPicture(manifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  activity.$['android:supportsPictureInPicture'] = 'true';
  activity.$['android:configChanges'] =
    'orientation|screenSize|screenLayout|smallestScreenSize|uiMode';
}

/**
 * Splash screen look — the user-visible fix for the white flash with the
 * zoomed grey adaptive icon.
 *
 *  • Android 12+ system splash (SplashScreen API): without windowSplashScreen*
 *    attrs the platform falls back to a WHITE background and zooms the
 *    launcher icon into the circular mask. Pin the dark brand background and
 *    a purpose-built BT monogram. Ignored on API < 31; stable API going
 *    forward (works on future Android versions).
 *  • Legacy splash drawable/colors shipped by the template are white by
 *    default and never read app.json — override them here so every path
 *    (≤11 windowBackground, Theme.App.SplashScreen, expo runtime view)
 *    shows the dark BT splash.
 */
function withSplashLook(config, projectRoot) {
  config = withAndroidStyles(config, (mod) => {
    // Android resource XML mods expose `{ resources: { style: [...] } }`.
    const styles = mod.modResults.resources?.style ?? [];
    const appTheme = styles.find((st) => st.$?.['name'] === 'AppTheme');
    if (!appTheme) return mod;
    appTheme.item = appTheme.item ?? [];
    const has = (name) => appTheme.item.some((i) => i.$?.['name'] === name);
    if (!has('android:windowSplashScreenBackground')) {
      appTheme.item.push({
        $: { name: 'android:windowSplashScreenBackground' },
        _: '#07080A',
      });
    }
    if (!has('android:windowSplashScreenAnimatedIcon')) {
      appTheme.item.push({
        $: { name: 'android:windowSplashScreenAnimatedIcon' },
        _: '@drawable/splash_bt_icon',
      });
    }
    return mod;
  });
  config = withDangerousMod(config, [
    'android',
    (mod) => {
      const res = path.join(
        mod.modRequest.projectRoot,
        'android', 'app', 'src', 'main', 'res'
      );
      // 1. Monogram icon for the Android 12+ system splash.
      const drawableDir = path.join(res, 'drawable');
      fs.mkdirSync(drawableDir, { recursive: true });
      const iconSrc = path.join(projectRoot, 'assets', 'splash-bt-icon.png');
      fs.copyFileSync(iconSrc, path.join(drawableDir, 'splash_bt_icon.png'));
      // 2. Force the splash background color (template default is #FFFFFF).
      const colorsPath = path.join(res, 'values', 'colors.xml');
      if (fs.existsSync(colorsPath)) {
        let colors = fs.readFileSync(colorsPath, 'utf8');
        colors = colors.replace(
          /(<color name="splashscreen_background">)[^<]*(<\/color>)/,
          '$1#07080A$2'
        );
        fs.writeFileSync(colorsPath, colors);
      }
      // 3. Replace every splashscreen_logo density with the dark BT splash.
      const splashSrc = path.join(projectRoot, 'assets', 'splash.png');
      for (const d of [
        'drawable-mdpi', 'drawable-hdpi', 'drawable-xhdpi',
        'drawable-xxhdpi', 'drawable-xxxhdpi',
      ]) {
        const logo = path.join(res, d, 'splashscreen_logo.png');
        if (fs.existsSync(logo)) fs.copyFileSync(splashSrc, logo);
      }
      return mod;
    },
  ]);
  return config;
}

module.exports = function withBTPlayerAndroid(config, projectRoot) {
  config = withPipLeaveHint(config);
  config = withSplashLook(config, projectRoot ?? process.cwd());
  return withAndroidManifest(config, (mod) => {
    applyMaxSdkPermissions(mod.modResults);
    declarePlaybackService(mod.modResults);
    addShareIntentFilter(mod.modResults);
    enablePictureInPicture(mod.modResults);
    declarePipActionReceiver(mod.modResults);
    return mod;
  });
};

/** ENGINE 6: receiver for native PiP RemoteActions (rewind/toggle/next). */
function declarePipActionReceiver(manifest) {
  const application = manifest.application?.[0];
  if (!application) return;
  application.receiver = application.receiver ?? [];
  const already = application.receiver.some(
    (r) => r.$?.['android:name'] === 'com.btplayer.core.PiPActionReceiver'
  );
  if (already) return;
  application.receiver.push({
    $: {
      'android:name': 'com.btplayer.core.PiPActionReceiver',
      'android:exported': 'false',
    },
  });
}

/** ENGINE 6: auto-enter PiP when the user leaves a playing video (Home / app switch). */
function withPipLeaveHint(config) {
  return withMainActivity(config, (mod) => {
    let src = mod.modResults.contents;
    if (src.includes('onUserLeaveHint')) return mod;
    const importLine = 'import com.btplayer.core.PiPHelper\n';
    if (!src.includes(importLine)) {
      const firstImport = src.match(/^import .+\n/m);
      if (!firstImport) return mod;
      src = src.replace(firstImport[0], firstImport[0] + importLine);
    }
    if (!/\n}\s*$/.test(src)) return mod;
    src = src.replace(
      /\n}\s*$/,
      '\n\n  override fun onUserLeaveHint() {\n' +
        '    super.onUserLeaveHint()\n' +
        '    PiPHelper.maybeEnter(this)\n' +
        '  }\n}\n'
    );
    mod.modResults.contents = src;
    return mod;
  });
};
