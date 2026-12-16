// ─── ENGINE 5: floating IDENTIFY radar + Spatial Obsidian Glass result card ────
// Dual-use: the FAB (FEED / VIDEO) and the search-pill radar (MUSIC) both drive
// the same 6s capture → AudD pipeline and open this sheet with one-tap actions.

import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { identifySong, type IdentifyResult } from '../services/identify';
import { useLibrary } from '../stores/libraryStore';
import { useVault } from '../stores/vaultStore';
import { fetchTopic } from '../services/streamResolver';
import { playAudioQueue, ensureVisualizer } from '../hooks/useEngine';
import { colors, fonts, radius } from '../theme';

type Phase = 'idle' | 'listening' | 'done' | 'error';

export function useIdentify() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<IdentifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const run = useCallback(async () => {
    if (phase === 'listening') return;
    setPhase('listening');
    setResult(null);
    setError(null);
    setToast(null);
    try {
      const found = await identifySong();
      setResult(found);
      setPhase('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'IDENTIFY FAILED');
      setPhase('error');
    }
  }, [phase]);

  const close = useCallback(() => {
    setPhase('idle');
    setResult(null);
    setError(null);
    setToast(null);
  }, []);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 2600);
  }, []);

  return { phase, result, error, toast, run, close, flash };
}

type IdentifyController = ReturnType<typeof useIdentify>;

/** One-tap actions on the recognition card. */
function IdentifyActions({ ctl }: { ctl: IdentifyController }) {
  const r = ctl.result;
  if (!r) return null;

  const query = `${r.title} ${r.artist}`.trim();

  const playLocal = () => {
    const tracks = useLibrary.getState().tracks;
    const q = r.title.toLowerCase();
    const a = r.artist.toLowerCase();
    const match = tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (a.length > 0 && t.artist.toLowerCase().includes(a)) ||
        q.includes(t.title.toLowerCase())
    );
    if (match.length === 0) {
      ctl.flash('NOT IN LOCAL LIBRARY — USE YTM IMPORT');
      return;
    }
    playAudioQueue(
      match.map((t) => ({
        id: t.id,
        uri: t.uri,
        title: t.title,
        artist: t.artist,
        durationMs: t.durationMs,
      })),
      0,
      0
    );
    void ensureVisualizer();
    ctl.flash(`PLAYING ${match.length} LOCAL MATCH${match.length > 1 ? 'ES' : ''}`);
  };

  const openYtm = () => {
    const url = `https://music.youtube.com/search?q=${encodeURIComponent(query)}`;
    void Linking.openURL(url).catch(() => ctl.flash('YTM UNAVAILABLE'));
  };

  const saveVault = async () => {
    try {
      const items = await fetchTopic(query);
      const first = items[0];
      if (!first?.uri) {
        ctl.flash('RESOLVER NEEDED FOR VAULT SAVE');
        return;
      }
      useVault.getState().add({
        id: `identify:${Date.now()}`,
        uri: first.uri,
        title: r.title,
        artist: r.artist,
        durationMs: first.durationMs ?? 0,
        kind: 'audio',
      });
      ctl.flash('SAVED TO VAULT (.m4a VIA RESOLVER)');
    } catch {
      ctl.flash('VAULT SAVE FAILED');
    }
  };

  const copyTitle = async () => {
    await Clipboard.setStringAsync(`${r.title} — ${r.artist}`);
    ctl.flash('TITLE COPIED');
  };

  const shareLink = async () => {
    try {
      await Share.share({
        message: `${r.title} — ${r.artist}${r.songLink ? `\n${r.songLink}` : ''}`,
      });
    } catch {
      /* user dismissed */
    }
  };

  return (
    <View style={styles.actions}>
      <Pressable style={[styles.action, styles.actionPrimary]} onPress={playLocal}>
        <Ionicons name="play" size={15} color={colors.bg} />
        <Text style={[styles.actionText, styles.actionTextPrimary]}>PLAY</Text>
      </Pressable>
      <Pressable style={styles.action} onPress={openYtm}>
        <Ionicons name="logo-youtube" size={15} color={colors.accent} />
        <Text style={styles.actionText}>IMPORT YTM</Text>
      </Pressable>
      <Pressable style={styles.action} onPress={() => void saveVault()}>
        <Ionicons name="download-outline" size={15} color={colors.cyan} />
        <Text style={[styles.actionText, { color: colors.cyan }]}>VAULT</Text>
      </Pressable>
      <Pressable style={styles.action} onPress={() => void copyTitle()}>
        <Ionicons name="copy-outline" size={15} color={colors.textDim} />
        <Text style={styles.actionText}>COPY</Text>
      </Pressable>
      <Pressable style={styles.action} onPress={() => void shareLink()}>
        <Ionicons name="share-outline" size={15} color={colors.textDim} />
        <Text style={styles.actionText}>SHARE</Text>
      </Pressable>
    </View>
  );
}

/** Result sheet — Spatial Obsidian Glass card over any screen. */
export function IdentifySheet({ ctl }: { ctl: IdentifyController }) {
  const visible = ctl.phase === 'listening' || ctl.phase === 'done' || ctl.phase === 'error';
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={ctl.close}>
      <Pressable style={styles.backdrop} onPress={ctl.phase === 'listening' ? undefined : ctl.close}>
        <View style={styles.card}>
          {ctl.phase === 'listening' ? (
            <View style={styles.listening}>
              <View style={styles.radar}>
                <Ionicons name="radio" size={26} color={colors.accent} />
              </View>
              <Text style={styles.listeningTitle}>LISTENING…</Text>
              <Text style={styles.listeningSub}>CAPTURING ROOM AUDIO — 6 SECONDS</Text>
              <ActivityIndicator color={colors.accent} style={{ marginTop: 14 }} />
            </View>
          ) : ctl.phase === 'error' ? (
            <View style={styles.listening}>
              <Ionicons name="alert-circle-outline" size={34} color={colors.danger} />
              <Text style={styles.errorText}>{ctl.error ?? 'IDENTIFY FAILED'}</Text>
              <Pressable style={[styles.action, styles.actionPrimary]} onPress={ctl.close}>
                <Text style={[styles.actionText, styles.actionTextPrimary]}>CLOSE</Text>
              </Pressable>
            </View>
          ) : ctl.result ? (
            <View>
              <View style={styles.resultHead}>
                {ctl.result.artworkUrl ? (
                  <Image source={{ uri: ctl.result.artworkUrl }} style={styles.art} />
                ) : (
                  <View style={[styles.art, styles.artFallback]}>
                    <Ionicons name="musical-notes" size={26} color={colors.accent} />
                  </View>
                )}
                <View style={styles.resultMeta}>
                  <Text numberOfLines={2} style={styles.resultTitle}>
                    {ctl.result.title}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultArtist}>
                    {ctl.result.artist}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultAlbum}>
                    {ctl.result.album || '—'}
                    {ctl.result.year ? ` · ${ctl.result.year}` : ''}
                  </Text>
                </View>
                <Pressable hitSlop={10} onPress={ctl.close}>
                  <Ionicons name="close" size={20} color={colors.textDim} />
                </Pressable>
              </View>
              <IdentifyActions ctl={ctl} />
              {ctl.toast ? <Text style={styles.toast}>{ctl.toast}</Text> : null}
            </View>
          ) : null}
        </View>
      </Pressable>
    </Modal>
  );
}

/** Floating radar — drop into FEED / VIDEO screens. */
export function IdentifyFab({ ctl, bottom = 24 }: { ctl: IdentifyController; bottom?: number }) {
  return (
    <>
      <Pressable
        style={[styles.fab, { bottom }]}
        onPress={() => void ctl.run()}
        disabled={ctl.phase === 'listening'}
      >
        <Ionicons name="radio" size={22} color={colors.bg} />
        <Text style={styles.fabText}>IDENTIFY</Text>
      </Pressable>
      <IdentifySheet ctl={ctl} />
    </>
  );
}

/** Search-pill radar — MUSIC screen inline variant. */
export function IdentifyRadar({ ctl }: { ctl: IdentifyController }) {
  return (
    <>
      <Pressable hitSlop={8} onPress={() => void ctl.run()} disabled={ctl.phase === 'listening'}>
        <Ionicons
          name="radio"
          size={17}
          color={ctl.phase === 'listening' ? colors.accent : colors.textDim}
        />
      </Pressable>
      <IdentifySheet ctl={ctl} />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(6,7,9,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: radius.lg ?? 18,
    backgroundColor: 'rgba(22,26,34,0.94)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.10)',
    padding: 18,
  },
  listening: { alignItems: 'center', paddingVertical: 18 },
  radar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(255,107,0,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,107,0,0.5)',
  },
  listeningTitle: {
    marginTop: 14,
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 14,
    letterSpacing: 2,
  },
  listeningSub: {
    marginTop: 6,
    color: colors.textDim,
    fontFamily: fonts.monoRegular,
    fontSize: 10,
    letterSpacing: 1.4,
  },
  errorText: {
    marginTop: 12,
    marginBottom: 14,
    color: colors.danger,
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 1,
    textAlign: 'center',
  },
  resultHead: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  art: { width: 76, height: 76, borderRadius: 12, backgroundColor: colors.surfaceRaised },
  artFallback: { alignItems: 'center', justifyContent: 'center' },
  resultMeta: { flex: 1 },
  resultTitle: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 15,
    letterSpacing: 0.4,
  },
  resultArtist: {
    color: colors.accent,
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
    marginTop: 4,
  },
  resultAlbum: {
    color: colors.textDim,
    fontFamily: fonts.monoRegular,
    fontSize: 11,
    marginTop: 3,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 16,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.10)',
  },
  actionPrimary: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  actionText: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1,
  },
  actionTextPrimary: { color: colors.bg },
  toast: {
    marginTop: 12,
    color: colors.cyan,
    fontFamily: fonts.monoRegular,
    fontSize: 10,
    letterSpacing: 1,
    textAlign: 'center',
  },
  fab: {
    position: 'absolute',
    left: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.accent,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  fabText: {
    color: colors.bg,
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 1.6,
  },
});
