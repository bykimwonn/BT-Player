import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { SegmentedSwitcher, type Workspace } from '../components/SegmentedSwitcher';
import { MiniPlayerPill } from '../components/MiniPlayerPill';
import { MusicScreen } from '../screens/MusicScreen';
import { VideoScreen } from '../screens/VideoScreen';
import { FeedScreen } from '../screens/FeedScreen';
import { ShareActionsSheet } from '../screens/ShareActionsSheet';
import { onSharedText, consumeSharedText, type SharedPayload } from '../services/shareReceiver';
import { scanLibrary } from '../services/mediaScanner';
import { useSettings } from '../stores/settingsStore';
import { useFeed } from '../stores/feedStore';
import { resolveFeed } from '../services/streamResolver';
import { colors, fonts } from '../theme';

/** Home: top segmented switcher + Settings gear + Vault, three workspaces, mini-player. */
export default function HomeScreen() {
  const router = useRouter();
  const [workspace, setWorkspace] = useState<Workspace>('MUSIC');
  const [share, setShare] = useState<SharedPayload | null>(null);
  const autoScan = useSettings((s) => s.autoScanOnLaunch);
  const feedTopic = useFeed((s) => s.topic);

  useEffect(() => {
    const off = onSharedText((payload) => setShare(payload));
    return off;
  }, []);

  useEffect(() => {
    if (autoScan) void scanLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (workspace === 'FEED') void resolveFeed(feedTopic);
  }, [workspace, feedTopic]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <SegmentedSwitcher value={workspace} onChange={setWorkspace} />
        <Pressable style={styles.iconBtn} onPress={() => router.push('/vault')} hitSlop={8}>
          <Ionicons name="lock-closed-outline" size={19} color={colors.cyan} />
        </Pressable>
        <Pressable style={styles.iconBtn} onPress={() => router.push('/settings')} hitSlop={8}>
          <Ionicons name="settings-outline" size={19} color={colors.text} />
        </Pressable>
      </View>

      <View style={styles.brandRow}>
        <View style={styles.screw} />
        <Text style={styles.brand}>BT PLAYER</Text>
        <View style={styles.brandLine} />
        <Text style={styles.brandSub}>TACTILE HARDWARE</Text>
        <View style={styles.screw} />
      </View>

      <View style={styles.content}>
        {workspace === 'MUSIC' ? <MusicScreen onOpenStage={() => router.push('/stage')} onOpenDsp={() => router.push('/dsp')} /> : null}
        {workspace === 'VIDEO' ? <VideoScreen /> : null}
        {workspace === 'FEED' ? <FeedScreen /> : null}
      </View>

      <MiniPlayerPill />

      {share ? (
        <ShareActionsSheet
          payload={share}
          onDismiss={() => {
            consumeSharedText();
            setShare(null);
          }}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingTop: 6, gap: 4 },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginRight: 6,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    marginTop: 12,
    marginBottom: 6,
  },
  screw: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.surfaceRaised },
  brand: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 3, color: colors.accent },
  brandLine: { flex: 1, height: 1, backgroundColor: colors.hairline },
  brandSub: { fontFamily: fonts.monoRegular, fontSize: 8, letterSpacing: 2, color: colors.textFaint },
  content: { flex: 1 },
});
