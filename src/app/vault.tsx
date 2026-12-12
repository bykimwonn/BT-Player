import React, { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import * as LocalAuthentication from 'expo-local-authentication';
import { useVault } from '../stores/vaultStore';
import { useSettings } from '../stores/settingsStore';
import { deleteVaultFile } from '../services/vaultTransfer';
import { playAudioQueue } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';
import { fmt } from '../components/WaveformScrubber';

/** The Vault — biometric gate, hidden media, move-out delete. */
export default function VaultScreen() {
  const router = useRouter();
  const { items, unlocked, setUnlocked, remove } = useVault();
  const authEnabled = useSettings((s) => s.vaultAuthEnabled);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlock = async () => {
    setChecking(true);
    setError(null);
    try {
      if (!authEnabled) {
        setUnlocked(true);
        return;
      }
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHardware || !enrolled) {
        // No biometrics enrolled — fall back to device credential if present.
        const res = await LocalAuthentication.authenticateAsync({
          promptMessage: 'Unlock The Vault',
          fallbackLabel: 'Use passcode',
          disableDeviceFallback: false,
        });
        setUnlocked(res.success);
        if (!res.success) setError(res.error ?? 'AUTH FAILED');
        return;
      }
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock The Vault',
        fallbackLabel: 'Use passcode',
      });
      setUnlocked(res.success);
      if (!res.success) setError(res.error ?? 'AUTH FAILED');
    } catch (e) {
      setError(e instanceof Error ? e.message.toUpperCase() : 'AUTH ERROR');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (authEnabled && !unlocked) void unlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const playVaultItem = (id: string) => {
    const idx = items.findIndex((i) => i.id === id);
    if (idx < 0) return;
    playAudioQueue(
      items.map((i) => ({ id: i.id, uri: i.uri, title: i.title, artist: i.artist, durationMs: i.durationMs })),
      idx,
      0
    );
    router.back();
  };

  const confirmDelete = (id: string, uri: string) => {
    Alert.alert('Remove from Vault', 'The file will be deleted from disk.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void deleteVaultFile(uri);
          remove(id);
        },
      },
    ]);
  };

  if (authEnabled && !unlocked) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.lockWrap}>
          <View style={styles.lockRing}>
            <Ionicons name="lock-closed" size={38} color={colors.accent} />
          </View>
          <Text style={styles.lockTitle}>THE VAULT</Text>
          <Text style={styles.lockSub}>BIOMETRIC GATE · {items.length} ITEMS HIDDEN</Text>
          {error ? <Text style={styles.lockError}>{error}</Text> : null}
          <Pressable style={styles.unlockBtn} onPress={() => void unlock()} disabled={checking}>
            <Text style={styles.unlockText}>{checking ? 'AUTHENTICATING…' : 'UNLOCK'}</Text>
          </Pressable>
          <Pressable onPress={() => router.back()}>
            <Text style={styles.cancel}>CANCEL</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.headerTitle}>VAULT</Text>
        <Pressable onPress={() => setUnlocked(false)} hitSlop={10}>
          <Ionicons name="lock-closed-outline" size={19} color={colors.cyan} />
        </Pressable>
      </View>

      {items.length === 0 ? (
        <View style={styles.empty}>
          <Ionicons name="shield-outline" size={44} color={colors.textFaint} />
          <Text style={styles.emptyText}>VAULT EMPTY</Text>
          <Text style={styles.emptyHint}>SHARE → DOWNLOAD TO VAULT SAVES HERE</Text>
        </View>
      ) : (
        <FlashList
          data={items}
          keyExtractor={(i) => i.id}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <Pressable style={styles.cardMain} onPress={() => playVaultItem(item.id)}>
                <View style={[styles.kind, item.kind === 'video' && styles.kindVideo]}>
                  <Ionicons
                    name={item.kind === 'video' ? 'videocam' : 'musical-notes'}
                    size={15}
                    color={colors.bg}
                  />
                </View>
                <View style={styles.meta}>
                  <Text numberOfLines={1} style={styles.title}>
                    {item.title}
                  </Text>
                  <Text style={styles.sub}>
                    {item.artist} · {fmt(item.durationMs)}
                  </Text>
                </View>
                <Ionicons name="play-circle-outline" size={22} color={colors.accent} />
              </Pressable>
              <Pressable style={styles.del} onPress={() => confirmDelete(item.id, item.uri)} hitSlop={8}>
                <Ionicons name="trash-outline" size={17} color={colors.danger} />
              </Pressable>
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerTitle: { fontFamily: fonts.mono, fontSize: 13, letterSpacing: 3, color: colors.accent },
  lockWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  lockRing: {
    width: 92,
    height: 92,
    borderRadius: 46,
    borderWidth: 2,
    borderColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  lockTitle: { fontFamily: fonts.display, fontSize: 22, color: colors.text, letterSpacing: 4 },
  lockSub: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.6, color: colors.textDim },
  lockError: { fontFamily: fonts.mono, fontSize: 10, color: colors.danger, letterSpacing: 1 },
  unlockBtn: {
    marginTop: 10,
    paddingHorizontal: 34,
    paddingVertical: 13,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
  },
  unlockText: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 2, color: colors.bg },
  cancel: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.5, color: colors.textFaint, marginTop: 6 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  emptyText: { fontFamily: fonts.mono, fontSize: 12, letterSpacing: 2, color: colors.textFaint },
  emptyHint: { fontFamily: fonts.monoRegular, fontSize: 9, letterSpacing: 1, color: colors.textFaint },
  list: { paddingHorizontal: 14, paddingBottom: 30 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 8,
    overflow: 'hidden',
  },
  cardMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10 },
  kind: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kindVideo: { backgroundColor: colors.cyan },
  meta: { flex: 1 },
  title: { fontFamily: fonts.bodyMedium, fontSize: 13.5, color: colors.text },
  sub: { fontFamily: fonts.monoRegular, fontSize: 10, color: colors.textDim, marginTop: 1 },
  del: { padding: 14, borderLeftWidth: 1, borderLeftColor: colors.hairline, height: '100%', justifyContent: 'center' },
});
