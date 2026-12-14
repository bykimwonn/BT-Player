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
import { usePlayer } from '../stores/playerStore';
import { playAudioQueue } from '../hooks/useEngine';
import { fmt } from '../components/WaveformScrubber';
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
  const current = usePlayer((s) => s.current);
  const playing = usePlayer((s) => s.playing);
  const lastSession = useSettings((s) => s.lastSession);
  const setSetting = useSettings((s) => s.set);

  // Persist the last playing track every 5s → Home "continue" card after relaunch.
  useEffect(() => {
    if (!playing || !current?.id) return;
    const iv = setInterval(() => {
      const st = usePlayer.getState();
      if (!st.playing || !st.current?.id) return;
      setSetting('lastSession', {
        id: st.current.id,
        uri: st.current.uri ?? '',
        title: st.current.title ?? '',
        artist: st.current.artist ?? '',
        durationMs: st.durationMs,
        positionMs: st.positionMs,
        at: Date.now(),
      });
    }, 5000);
    return () => clearInterval(iv);
  }, [playing, current, setSetting]);

  const continueLast = () => {
    const ls = useSettings.getState().lastSession;
    if (!ls?.uri) return;
    playAudioQueue(
      [{ id: ls.id, uri: ls.uri, title: ls.title, artist: ls.artist, durationMs: ls.durationMs }],
      0,
      ls.positionMs
    );
  };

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

      {lastSession && !current?.id ? (
        <View style={styles.resumeRow}>
          <Pressable style={styles.resumeMain} onPress={continueLast}>
            <Ionicons name="play-circle" size={24} color={colors.accent} />
            <View style={{ flex: 1 }}>
              <Text style={styles.resumeTitle} numberOfLines={1}>
                CONTINUE · {lastSession.title || 'LAST TRACK'}
              </Text>
              <Text style={styles.resumeSub} numberOfLines={1}>
                {fmt(lastSession.positionMs)} / {fmt(lastSession.durationMs)} ·{' '}
                {lastSession.artist || 'Unknown'}
              </Text>
            </View>
          </Pressable>
          <Pressable hitSlop={8} onPress={() => setSetting('lastSession', null)}>
            <Ionicons name="close-circle-outline" size={20} color={colors.textFaint} />
          </Pressable>
        </View>
      ) : null}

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
  resumeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 14,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    backgroundColor: 'rgba(255,107,0,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,0,0.45)',
  },
  resumeMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 11 },
  resumeTitle: { fontFamily: fonts.bodyBold, fontSize: 13, color: colors.text },
  resumeSub: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, marginTop: 2 },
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
