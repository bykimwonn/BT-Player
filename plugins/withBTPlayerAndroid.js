/**
 * withBTPlayerAndroid — Expo config plugin for BT Player.
 *
 * Applies the native manifest requirements that `app.json.android.permissions`
 * cannot express (maxSdkVersion variants, the playback service declaration,
 * the shared-text intent filter and the module manifest wiring).
 */
const { withAndroidManifest, withMainActivity, AndroidConfig } = require('@expo/config-plugins');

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

module.exports = function withBTPlayerAndroid(config) {
  config = withPipLeaveHint(config);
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
