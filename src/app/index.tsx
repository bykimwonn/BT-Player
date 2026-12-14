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
      {/* Wordmark header — hidden on FEED so the feed runs full screen
          (its own ⋮ menu holds source/pool/sign-in/topic options). */}
      {workspace !== 'FEED' ? (
        <View style={styles.header}>
          <View style={styles.wordmarkBlock}>
            <Text style={styles.wordmark}>BT PLAYER</Text>
            <View style={styles.wordmarkRule} />
          </View>
          <View style={styles.headerIcons}>
            <Pressable style={styles.iconBtn} onPress={() => router.push('/vault')} hitSlop={8}>
              <Ionicons name="lock-closed-outline" size={18} color={colors.cyan} />
            </Pressable>
            <Pressable style={styles.iconBtn} onPress={() => router.push('/settings')} hitSlop={8}>
              <Ionicons name="settings-outline" size={18} color={colors.text} />
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={styles.tabsRow}>
        <SegmentedSwitcher value={workspace} onChange={setWorkspace} />
      </View>

      <View style={styles.content}>
        {workspace === 'MUSIC' ? <MusicScreen /> : null}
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
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  wordmarkBlock: { gap: 7 },
  wordmark: { fontFamily: fonts.bodyBold, fontSize: 23, letterSpacing: 0.6, color: colors.text },
  wordmarkRule: { width: 54, height: 3, borderRadius: 2, backgroundColor: colors.accent },
  headerIcons: { flexDirection: 'row', gap: 8, paddingTop: 2 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  tabsRow: { marginTop: 14 },
  content: { flex: 1 },
});
