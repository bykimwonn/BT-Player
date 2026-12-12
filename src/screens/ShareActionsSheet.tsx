import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { FadeInDown, FadeOut } from 'react-native-reanimated';
import { colors, fonts, radius } from '../theme';
import type { SharedPayload } from '../services/shareReceiver';
import { useVideo } from '../stores/videoStore';
import { enterGhostMode } from '../hooks/useEngine';
import { useVault } from '../stores/vaultStore';
import { btPlayer } from '../native/btPlayer';
import { downloadToVaultFile } from '../services/vaultTransfer';

type Props = {
  payload: SharedPayload;
  onDismiss: () => void;
};

/**
 * Share-sheet receiver actions: Stream in Theater / Listen in Ghost Mode /
 * Download to Vault. Parses URLs out of the shared TikTok / YouTube /
 * Instagram / Facebook / X text.
 */
export function ShareActionsSheet({ payload, onDismiss }: Props) {
  const router = useRouter();
  const setQueue = useVideo((s) => s.setQueue);
  const addToVault = useVault((s) => s.add);

  const url = extractUrl(payload.text);
  const title = deriveTitle(payload.text, url);

  const streamInTheater = () => {
    if (!url) return;
    const item = { id: `share:${Date.now()}`, uri: url, title, durationMs: 0, source: 'share' as const };
    const queue = [item, ...useVideo.getState().queue];
    setQueue(queue, 0);
    onDismiss();
    router.push({ pathname: '/theater', params: { index: '0' } });
  };

  const listenInGhost = () => {
    if (!url) return;
    enterGhostMode(url, title, 'Shared link', 0);
    onDismiss();
    btPlayer.play();
  };

  const onSaveToVault = async () => {
    if (!url) return;
    const saved = await downloadToVaultFile(url, title);
    if (saved) {
      addToVault(saved);
    }
    onDismiss();
  };

  return (
    <Animated.View entering={FadeInDown.duration(240)} exiting={FadeOut.duration(160)} style={styles.backdrop}>
      <View style={styles.sheet}>
        <View style={styles.grabber} />
        <View style={styles.headerRow}>
          <Ionicons name="share-outline" size={16} color={colors.accent} />
          <Text style={styles.header}>SHARE RECEIVED</Text>
          <Pressable onPress={onDismiss} hitSlop={10}>
            <Ionicons name="close" size={18} color={colors.textDim} />
          </Pressable>
        </View>

        <Text numberOfLines={4} style={styles.preview}>
          {payload.text}
        </Text>
        {url ? (
          <Text numberOfLines={1} style={styles.url}>
            {url}
          </Text>
        ) : (
          <Text style={styles.noUrl}>NO LINK FOUND IN SHARED TEXT</Text>
        )}

        <Pressable style={[styles.action, !url && styles.actionDisabled]} onPress={streamInTheater} disabled={!url}>
          <Ionicons name="play-circle-outline" size={20} color={colors.accent} />
          <View style={styles.actionMeta}>
            <Text style={styles.actionTitle}>STREAM IN THEATER</Text>
            <Text style={styles.actionSub}>Full-screen gesture player</Text>
          </View>
        </Pressable>

        <Pressable style={[styles.action, !url && styles.actionDisabled]} onPress={listenInGhost} disabled={!url}>
          <Ionicons name="headset-outline" size={20} color={colors.cyan} />
          <View style={styles.actionMeta}>
            <Text style={[styles.actionTitle, { color: colors.cyan }]}>LISTEN IN GHOST MODE</Text>
            <Text style={styles.actionSub}>Audio-only, screen off</Text>
          </View>
        </Pressable>

        <Pressable style={[styles.action, !url && styles.actionDisabled]} onPress={onSaveToVault} disabled={!url}>
          <Ionicons name="download-outline" size={20} color={colors.success} />
          <View style={styles.actionMeta}>
            <Text style={[styles.actionTitle, { color: colors.success }]}>DOWNLOAD TO VAULT</Text>
            <Text style={styles.actionSub}>
              Saved behind biometric lock
            </Text>
          </View>
        </Pressable>
      </View>
    </Animated.View>
  );
}

function extractUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s<>"']+/);
  return m ? m[0].replace(/[.,;)\]]+$/, '') : null;
}

function deriveTitle(text: string, url: string | null): string {
  const withoutUrl = url ? text.replace(url, '').trim() : text.trim();
  return withoutUrl.slice(0, 80) || 'Shared media';
}

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(7, 8, 10, 0.82)',
    justifyContent: 'flex-end',
    zIndex: 100,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    padding: 18,
    paddingBottom: 30,
    gap: 10,
  },
  grabber: { alignSelf: 'center', width: 42, height: 4, borderRadius: 2, backgroundColor: colors.surfaceRaised },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  header: { flex: 1, fontFamily: fonts.mono, fontSize: 11, letterSpacing: 2, color: colors.accent },
  preview: { fontFamily: fonts.body, fontSize: 13, color: colors.text, lineHeight: 18 },
  url: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.cyan },
  noUrl: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1, color: colors.danger },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  actionDisabled: { opacity: 0.4 },
  actionMeta: { flex: 1 },
  actionTitle: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 1.4, color: colors.accent },
  actionSub: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, marginTop: 2 },
});
