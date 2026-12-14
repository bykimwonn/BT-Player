import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import { btPlayer } from '../native/btPlayer';
import { useSettings } from '../stores/settingsStore';
import { colors, fonts, radius } from '../theme';

/**
 * Clean mobile Chrome UA — without the WebView `; wv` token Google's
 * sign-in flow never trips the "This browser or app may not be secure"
 * interstitial.
 */
export const CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Redmi 14C Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

type Service = 'youtube' | 'tiktok';

type Props = {
  service: Service;
  onClose: () => void;
};

/**
 * Module 1 — cookie-enabled auth WebView. Polls the native CookieManager for
 * real session cookies; on success it flushes to disk (survives reboot),
 * flips the connected badge and closes itself.
 */
export function AuthWebView({ service, onClose }: Props) {
  const set = useSettings((s) => s.set);
  const [busy, setBusy] = useState(false);
  const closedRef = useRef(false);

  const startUrl =
    service === 'youtube'
      ? 'https://accounts.google.com/ServiceLogin?service=youtube'
      : 'https://www.tiktok.com/login';

  useEffect(() => {
    void btPlayer.webSessionInit().catch(() => {});
    const iv = setInterval(() => {
      void btPlayer
        .webSessionStatus()
        .then((st) => {
          const ok = service === 'youtube' ? st?.youtube : st?.tiktok;
          if (ok && !closedRef.current) {
            closedRef.current = true;
            setBusy(true);
            clearInterval(iv);
            void btPlayer.webSessionFlush().catch(() => {});
            set(service === 'youtube' ? 'youtubeConnected' : 'tiktokConnected', true);
            if (service === 'youtube') set('feedWebSource', 'youtube');
            else set('feedWebSource', 'tiktok');
            onClose();
          }
        })
        .catch(() => {});
    }, 1500);
    return () => clearInterval(iv);
  }, [service, onClose, set]);

  return (
    <View style={styles.backdrop}>
      <View style={styles.chrome}>
        <View style={styles.headRow}>
          <Ionicons
            name={service === 'youtube' ? 'logo-youtube' : 'logo-tiktok'}
            size={16}
            color={service === 'youtube' ? colors.danger : colors.cyan}
          />
          <Text style={styles.headTitle}>
            {service === 'youtube' ? 'SIGN IN TO YOUTUBE' : 'SIGN IN TO TIKTOK'}
          </Text>
          <Pressable hitSlop={10} onPress={onClose} style={styles.close}>
            {busy ? <ActivityIndicator size="small" color={colors.accent} /> : <Ionicons name="close" size={20} color={colors.textDim} />}
          </Pressable>
        </View>
        <WebView
          source={{ uri: startUrl }}
          style={styles.web}
          userAgent={CHROME_UA}
          sharedCookiesEnabled
          domStorageEnabled
          databaseEnabled
          thirdPartyCookiesEnabled
          javaScriptEnabled
          allowsInlineMediaPlayback
          startInLoadingState
          renderLoading={() => (
            <View style={styles.loading}>
              <ActivityIndicator color={colors.accent} />
            </View>
          )}
          onNavigationStateChange={() => {
            // Persist cookies on every navigation so a mid-flow restart
            // never loses partial session state.
            void btPlayer.webSessionFlush().catch(() => {});
          }}
        />
        <Text style={styles.foot}>SESSION PERSISTS ACROSS RESTARTS · SIGN OUT ANYTIME IN SETTINGS</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(6, 7, 9, 0.94)',
    zIndex: 90,
    paddingTop: 48,
    paddingHorizontal: 10,
  },
  chrome: {
    flex: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.glassBorder,
    backgroundColor: colors.surface,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: colors.surfaceRaised,
  },
  headTitle: { flex: 1, fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.6, color: colors.text },
  close: { padding: 2 },
  web: { flex: 1, backgroundColor: colors.bg },
  loading: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
  foot: {
    fontFamily: fonts.monoRegular,
    fontSize: 8,
    letterSpacing: 0.8,
    color: colors.textFaint,
    textAlign: 'center',
    paddingVertical: 7,
    backgroundColor: colors.surfaceRaised,
  },
});
