import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import PagerView from 'react-native-pager-view';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import Animated, { FadeIn } from 'react-native-reanimated';
import { TOPICS, useFeed, type FeedItem } from '../stores/feedStore';
import { useSettings } from '../stores/settingsStore';
import {
  resolveFeed,
  fetchTopic,
  resolveStreamUrl,
  invalidateStreamUrl,
} from '../services/streamResolver';
import { btPlayer } from '../native/btPlayer';
import { enterGhostMode } from '../hooks/useEngine';
import { setPipOwner, getPipOwner } from '../hooks/useEngine';
import { useIdentify, IdentifyFab } from '../components/IdentifyFab';
import { useLiveCaptions, prepareTranslation, type Caption } from '../services/translate';
import { usePathname } from 'expo-router';
import { AuthWebView, CHROME_UA } from '../components/AuthWebView';
import { colors, fonts, radius } from '../theme';

type PoolStats = {
  ready: number;
  queued: number;
  downloading: number;
  watched: number;
  pinned: number;
  target: number;
  currentIndex: number;
  lastRefillAt?: number;
  lastRefillNote?: string;
  lastDownloadError?: string;
  lastFailedCandidate?: string;
};

type OfflineRow = {
  videoId: string;
  title: string;
  creator: string;
  topic: string;
  durationMs: number;
  localPath: string;
  pinned: boolean;
};

/**
 * FEED — the first-build YouTube WebView feed (search results / signed-in
 * Shorts), or the 100% offline rolling pool (`UNWATCHED_READY` rows from
 * SQLite). Look-ahead
 * candidates feed the native WorkManager prefetcher; every page change runs
 * the exact "10 videos ahead" auto-delete sweep.
 */
export function FeedScreen() {
  const { items, topic } = useFeed();
  const setTopic = useFeed((s) => s.setTopic);
  const poolDataMode = useSettings((s) => s.poolDataMode);
  const ytConnected = useSettings((s) => s.youtubeConnected);
  const { height } = useWindowDimensions();
  const [page, setPage] = useState(0);
  const [topH, setTopH] = useState(64);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newTopic, setNewTopic] = useState('');
  const setSetting = useSettings((s) => s.set);

  // — rolling pool state —
  const [source, setSource] = useState<'ONLINE' | 'OFFLINE'>('ONLINE');
  const [pool, setPool] = useState<PoolStats | null>(null);
  const [offlineItems, setOfflineItems] = useState<FeedItem[]>([]);
  const [loadingOffline, setLoadingOffline] = useState(false);
  const [pinnedMap, setPinnedMap] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [authService, setAuthService] = useState<'youtube' | null>(null);
  const topicCycleRef = useRef(0);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 2200);
  };

  // Kick the pool + start online resolution once.
  useEffect(() => {
    void resolveFeed(topic);
    void btPlayer.poolKickRefill().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pool status pill — refreshes every 5s while the feed is mounted.
  useEffect(() => {
    let alive = true;
    const tick = () => {
      void btPlayer
        .poolStatus()
        .then((j) => {
          if (!alive || !j) return;
          try {
            setPool(JSON.parse(j) as PoolStats);
          } catch {
            /* partial json — keep last */
          }
        })
        .catch(() => {});
    };
    tick();
    const iv = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, []);

  // ── refill engine ──────────────────────────────────────────────────────
  // The pool only fills when candidates carry REAL stream URLs — so each
  // cycle scrapes a topic, resolves each id through the YouTube player API
  // (direct googlevideo URL), inserts, then kicks the download worker.
  // Runs on: native deficit event · 20s tick · one delayed first kick.
  const customTopics = useSettings((s) => s.customFeedTopics);
  const refillBusyRef = useRef(false);

  const runRefillCycle = async () => {
    if (refillBusyRef.current || poolDataMode === 'WIFI_ONLY') return;
    refillBusyRef.current = true;
    let refillTopic = '—';
    try {
      const st = JSON.parse((await btPlayer.poolStatus()) || '{}') as PoolStats;
      let failedCandidate: Pick<FeedItem, 'id' | 'title' | 'creator' | 'topic' | 'durationMs'> | null = null;
      try {
        const saved = st.lastFailedCandidate ? JSON.parse(st.lastFailedCandidate) as Record<string, unknown> : null;
        if (saved && /^[\w-]{11}$/.test(String(saved.videoId ?? ''))) {
          failedCandidate = {
            id: String(saved.videoId),
            title: String(saved.title ?? 'Untitled'),
            creator: String(saved.creator ?? 'Unknown'),
            topic: String(saved.topic ?? 'For You'),
            durationMs: Number(saved.durationMs ?? 0),
          };
        }
      } catch {
        failedCandidate = null;
      }
      if ((st.downloading ?? 0) > 0) return;
      // A failed URL must be refreshed even if its queue row is still pending.
      // Otherwise we keep retrying the same signed URL until every attempt is spent.
      if ((st.queued ?? 0) > 0 && !failedCandidate) return;
      if ((st.ready ?? 0) >= (st.target ?? 3000) && !failedCandidate) return;
      const chips = [...TOPICS, ...customTopics];
      const t = failedCandidate?.topic || chips[topicCycleRef.current % chips.length];
      if (!failedCandidate) topicCycleRef.current++;
      refillTopic = t;
      const items = await fetchTopic(t);
      let resolveOk = 0;
      let resolveFail = 0;
      const cands: {
        videoId: string;
        url: string;
        title: string;
        creator: string;
        topic: string;
        durationMs: number;
      }[] = [];
      const resolvedIds = new Set<string>();
      const resolveCandidate = async (
        vid: string,
        meta: Pick<FeedItem, 'title' | 'creator' | 'topic' | 'durationMs'>,
        forceRefresh = false
      ) => {
        if (!/^[\w-]{11}$/.test(vid) || resolvedIds.has(vid)) return;
        resolvedIds.add(vid);
        if (forceRefresh) invalidateStreamUrl(vid);
        const url = await resolveStreamUrl(vid, false);
        if (url) {
          resolveOk++;
          cands.push({ videoId: vid, url, ...meta });
        } else {
          resolveFail++;
        }
      };
      for (const it of items.slice(0, 8)) {
        const vid = it.uri.match(/([\w-]{11})/)?.[1] ?? it.id;
        await resolveCandidate(vid, it, failedCandidate?.id === vid);
      }
      // Keep the exact failed row available for a fresh URL even when today's
      // search results have shifted and no longer include that video.
      if (failedCandidate && !resolvedIds.has(failedCandidate.id)) {
        await resolveCandidate(failedCandidate.id, failedCandidate, true);
      }
      if (cands.length > 0) {
        await btPlayer.poolAddCandidates(cands);
        await btPlayer.poolKickRefill();
      }
      void btPlayer.poolNote(
        JSON.stringify({
          fetchAt: Date.now(),
          fetched: items.length,
          resolveOk,
          resolveFail,
          added: cands.length,
          topic: t,
          error: items.length === 0 ? 'No search results returned' : undefined,
        })
      );
    } catch (error) {
      void btPlayer.poolNote(
        JSON.stringify({
          fetchAt: Date.now(),
          fetched: 0,
          resolveOk: 0,
          resolveFail: 0,
          added: 0,
          topic: refillTopic,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    } finally {
      refillBusyRef.current = false;
    }
  };

  useEffect(() => {
    const sub = btPlayer.onPoolNeedsRefill(() => void runRefillCycle());
    const iv = setInterval(() => void runRefillCycle(), 20_000);
    const first = setTimeout(() => void runRefillCycle(), 2_500);
    return () => {
      sub.remove();
      clearInterval(iv);
      clearTimeout(first);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolDataMode, customTopics]);

  // Candidate injection is centralized in runRefillCycle so only resolved
  // direct stream URLs enter the download queue (never watch-page HTML URLs).

  // Offline vault load (LIMIT-30 pages live in native; first page here).
  const loadOffline = async () => {
    setLoadingOffline(true);
    try {
      const j = await btPlayer.poolList(0, 100);
      const rows = JSON.parse(j || '[]') as OfflineRow[];
      setOfflineItems(
        rows.map((r) => ({
          id: r.videoId,
          uri: r.localPath.startsWith('file://') ? r.localPath : `file://${r.localPath}`,
          title: r.title,
          creator: r.creator,
          topic: r.topic,
          durationMs: r.durationMs,
        }))
      );
      setPinnedMap(Object.fromEntries(rows.map((r) => [r.videoId, !!r.pinned])));
    } catch {
      setOfflineItems([]);
    } finally {
      setLoadingOffline(false);
    }
  };

  const switchSource = (next: 'ONLINE' | 'OFFLINE') => {
    setSource(next);
    if (next === 'OFFLINE') void loadOffline();
  };

  const shownItems = useMemo(
    () => (source === 'OFFLINE' ? (topic === 'For You' ? offlineItems : offlineItems.filter((i) => i.topic === topic)) : items),
    [source, offlineItems, topic, items]
  );

  // Page change → exact "10-ahead" sweep + SMART look-ahead injection.
  const onPageSelected = (pos: number) => {
    setPage(pos);
    void btPlayer.poolOnFeedPage(pos).catch(() => {});
  };
  const identify = useIdentify();
  const toggleTranslate = () => {
    const next = !translateOn;
    useSettings.getState().set('translateEnabled', next);
    if (next) void prepareTranslation('en').catch(() => {});
  };
  // ENGINE 4 Mode B: live voice translate overlay on vertical reels.
  const translateOn = useSettings((st) => st.translateEnabled);
  // Screen focus for the live-caption gate. NOTE: this must come from
  // expo-router's own route store — `useIsFocused` from @react-navigation
  // reads a NavigationContext that expo-router (which vendors its own
  // react-navigation core) never provides, and threw
  // "Couldn't find a navigation object" every time the Feed mounted.
  const pathname = usePathname();
  const feedFocused = pathname === '/' || pathname === '/index';
  const liveCaption = useLiveCaptions(translateOn && feedFocused, '');

  const markWatched = (videoId: string) => {
    void btPlayer.poolMarkWatched(videoId, page).catch(() => {});
  };

  const togglePin = (videoId: string) => {
    const next = !pinnedMap[videoId];
    setPinnedMap((m) => ({ ...m, [videoId]: next }));
    void btPlayer.poolSetPinned(videoId, next).catch(() => {});
    showToast(next ? 'PINNED — VAULT PROTECTED' : 'UNPINNED');
  };

  // — signed-in YouTube Shorts (the only web source; TikTok removed) —
  const webSourceUrl = ytConnected ? 'https://www.youtube.com/shorts' : null;

  // ── compact feed chrome: one bar + a ⋮ menu that holds every option so the
  // feed itself gets the full screen height ──
  const menuBar = (
    <View style={styles.menuBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
      <View style={[styles.menuDot, { backgroundColor: source === 'ONLINE' ? colors.accent : colors.cyan }]} />
      <Text style={styles.menuSource} numberOfLines={1}>
        {source === 'ONLINE' ? 'ONLINE FEED' : `OFFLINE VAULT (${pool?.ready ?? 0})`}
      </Text>
      <Text style={styles.menuTopic} numberOfLines={1}>
        {topic.toUpperCase()}
      </Text>
      <Pressable style={styles.menuBtn} onPress={() => setMenuOpen(true)} hitSlop={10}>
        <Ionicons name="ellipsis-vertical" size={18} color={colors.text} />
      </Pressable>
    </View>
  );

  const feedMenu = menuOpen ? (
    <Modal visible animationType="fade" transparent onRequestClose={() => setMenuOpen(false)}>
      <Pressable style={styles.menuBackdrop} onPress={() => setMenuOpen(false)}>
        <Pressable style={styles.menuCard} onPress={() => {}}>
          <Text style={styles.menuTitle}>FEED MENU</Text>
          <SourceToggle
            source={source}
            onSwitch={(s) => {
              switchSource(s);
              setMenuOpen(false);
            }}
            ready={pool?.ready ?? 0}
          />
          <View style={styles.menuGap} />
          <PoolPill pool={pool} />
          <View style={styles.menuGap} />
          <ConnectionBadge
            connected={ytConnected}
            active={ytConnected}
            onPress={() => {
              if (!ytConnected) {
                setMenuOpen(false);
                setAuthService('youtube');
              }
            }}
          />
          <Text style={styles.menuSection}>POOL ENGINE · HOLD A CUSTOM TOPIC TO REMOVE</Text>
          <View style={styles.diagBox}>
            <Text style={styles.diagLine}>
              {pool?.ready ?? 0}/{pool?.target ?? 3000} READY · Q{pool?.queued ?? 0} · DL
              {pool?.downloading ?? 0}
            </Text>
            <Text style={styles.diagLine} numberOfLines={1}>
              {pool?.lastRefillAt
                ? `LAST REFILL ${new Date(pool.lastRefillAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}`
                : 'NO REFILL YET'}
              {refillNoteLabel(pool?.lastRefillNote)}
            </Text>
            {pool?.lastDownloadError ? (
              <Text style={styles.diagErr} numberOfLines={2}>
                DL ERR: {pool.lastDownloadError}
              </Text>
            ) : null}
          </View>
          <Pressable style={styles.refillBtn} onPress={() => void runRefillCycle()}>
            <Ionicons name="refresh" size={14} color={colors.bg} />
            <Text style={styles.refillBtnText}>REFILL NOW</Text>
          </Pressable>
          <Text style={styles.menuSection}>TOPIC</Text>
          <TopicChips
            topic={topic}
            custom={customTopics}
            onSelect={(t) => {
              setTopic(t);
              setMenuOpen(false);
            }}
            onRemove={(t) =>
              setSetting(
                'customFeedTopics',
                customTopics.filter((x) => x !== t)
              )
            }
          />
          <View style={styles.topicAddRow}>
            <TextInput
              value={newTopic}
              onChangeText={setNewTopic}
              placeholder="NEW TOPIC…"
              placeholderTextColor={colors.textFaint}
              style={styles.topicAddInput}
              autoCapitalize="none"
            />
            <Pressable
              style={styles.topicAddBtn}
              onPress={() => {
                const t = newTopic.trim();
                if (!t) return;
                const all = [...TOPICS, ...customTopics];
                if (!all.some((x) => x.toLowerCase() === t.toLowerCase())) {
                  setSetting('customFeedTopics', [...customTopics, t]);
                }
                setTopic(t);
                setNewTopic('');
              }}
            >
              <Text style={styles.topicAddBtnText}>ADD</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  ) : null;

  // ===== offline vault =====
  if (source === 'OFFLINE') {
    return (
      <View style={styles.wrap}>
        {menuBar}
        {loadingOffline ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.cyan} />
            <Text style={styles.centerText}>OPENING OFFLINE VAULT…</Text>
          </View>
        ) : shownItems.length === 0 ? (
          <View style={styles.center}>
            <Ionicons name="cloud-offline-outline" size={40} color={colors.textFaint} />
            <Text style={styles.centerText}>NO READY VIDEOS FOR THIS TOPIC YET</Text>
            <Text style={styles.centerHint}>SWIPE TO ONLINE FEED — THE POOL PREFILLS ITSELF</Text>
          </View>
        ) : (
          <PagerView
            style={styles.pager}
            orientation="vertical"
            overdrag
            onPageSelected={(e) => onPageSelected(e.nativeEvent.position)}
          >
            {shownItems.map((item, idx) => (
              <View key={item.id} style={[styles.page, { height: height - topH - 16 }]}>
                <FeedPlayer
                  item={item}
                  active={idx === page}
                  currentIndex={page}
                  onWatched={markWatched}
                  pinned={!!pinnedMap[item.id]}
                  onTogglePin={() => togglePin(item.id)}
                  offline
                  onNext={() => onPageSelected(Math.min(page + 1, shownItems.length - 1))}
                  caption={liveCaption}
                  translateOn={translateOn}
                  onToggleTranslate={toggleTranslate}
                />
              </View>
            ))}
          </PagerView>
        )}
        <IdentifyFab ctl={identify} bottom={24} />
        {feedMenu}

        {toast ? (
          <View style={styles.toast}>
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        ) : null}
        {authService ? <AuthWebView onClose={() => setAuthService(null)} /> : null}
      </View>
    );
  }

  // ===== ONLINE: the first-build feed — a transparent YouTube search
  // WebView (topic mix), or the signed-in Shorts feed when a Google
  // session exists. Resolver pagers were removed: this view is the feed. =====
  return (
    <View style={styles.wrap}>
      {menuBar}
      <View style={styles.fallback}>
        {!webSourceUrl ? (
          <View style={styles.fallbackBanner}>
            <Ionicons name="globe-outline" size={13} color={colors.warn} />
            <Text style={styles.fallbackText}>RESOLVER OFFLINE — WEBVIEW FALLBACK</Text>
          </View>
        ) : null}
        <WebView
          key={webSourceUrl ?? fallbackUrl(topic)}
          source={{ uri: webSourceUrl ?? fallbackUrl(topic) }}
          style={styles.webview}
          injectedJavaScript={YT_CHROME_CSS}
          userAgent={CHROME_UA}
          sharedCookiesEnabled
          domStorageEnabled
          databaseEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          startInLoadingState
          renderLoading={() => (
            <View style={styles.webLoading}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.webLoadingText}>LOADING FEED…</Text>
            </View>
          )}
        />
        {webSourceUrl ? (
          <View style={styles.webGhostHint} pointerEvents="none">
            <Text style={styles.webGhostText}>YOUTUBE SHORTS · PERSONAL FEED</Text>
          </View>
        ) : null}
      </View>
      {feedMenu}
      {toast ? (
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}
      {authService ? <AuthWebView onClose={() => setAuthService(null)} /> : null}
    </View>
  );
}

/** `[ONLINE FEED | OFFLINE VAULT (N)]` capsule toggle (§6 / Module 3). */
function SourceToggle({
  source,
  onSwitch,
  ready,
}: {
  source: 'ONLINE' | 'OFFLINE';
  onSwitch: (s: 'ONLINE' | 'OFFLINE') => void;
  ready: number;
}) {
  return (
    <View style={styles.sourceToggle}>
      <Pressable
        style={[styles.sourceSeg, source === 'ONLINE' && styles.sourceSegOn]}
        onPress={() => onSwitch('ONLINE')}
      >
        <Text style={[styles.sourceText, source === 'ONLINE' && styles.sourceTextOn]}>ONLINE FEED</Text>
      </Pressable>
      <Pressable
        style={[styles.sourceSeg, source === 'OFFLINE' && styles.sourceSegOffline]}
        onPress={() => onSwitch('OFFLINE')}
      >
        <Text style={[styles.sourceText, source === 'OFFLINE' && styles.sourceTextOffline]}>
          OFFLINE VAULT ({ready})
        </Text>
      </Pressable>
    </View>
  );
}

/** Live pool pill: `POOL: 2,940 / 3,000 READY • 60 SLOTS QUEUED`. */
function PoolPill({ pool }: { pool: PoolStats | null }) {
  if (!pool) return null;
  const slots = pool.queued + pool.downloading;
  return (
    <View style={styles.poolPill}>
      <View style={[styles.poolDot, { backgroundColor: slots > 0 ? colors.accent : colors.success }]} />
      <Text style={styles.poolPillText}>
        POOL: {pool.ready} / {pool.target} READY • {slots} SLOTS {pool.downloading > 0 ? 'DOWNLOADING' : 'QUEUED'}
      </Text>
    </View>
  );
}

/** Module 1 — feed top-bar connection badge (tap = select source / sign in). */
function ConnectionBadge({
  connected,
  active,
  onPress,
}: {
  connected: boolean;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={[
        styles.connBadge,
        connected && styles.connYt,
        active && styles.connActive,
      ]}
      onPress={onPress}
    >
      <Ionicons
        name="logo-youtube"
        size={11}
        color={connected ? colors.success : colors.textFaint}
      />
      <Text
        style={[
          styles.connText,
          connected && { color: colors.success },
        ]}
      >
        {connected ? 'YOUTUBE CONNECTED' : 'SIGN IN WITH GOOGLE'}
      </Text>
    </Pressable>
  );
}

function FeedPlayer({
  item,
  active,
  currentIndex,
  onWatched,
  pinned,
  onTogglePin,
  offline,
  onNext,
  caption,
  translateOn,
  onToggleTranslate,
}: {
  item: FeedItem;
  active: boolean;
  currentIndex: number;
  onWatched: (videoId: string) => void;
  pinned: boolean;
  onTogglePin: () => void;
  offline: boolean;
  onNext?: () => void;
  caption?: Caption | null;
  translateOn?: boolean;
  onToggleTranslate?: () => void;
}) {
  const player = useVideoPlayer(active ? item.uri : null, (p) => {
    p.loop = true;
    if (active) p.play();
  });

  useEffect(() => {
    if (active) {
      player.replace(item.uri);
      player.play();
    } else {
      player.pause();
    }
  }, [active, item.uri, player]);

  // Watched threshold: ≥5s or ≥70% completion → WATCHED_BUFFER (Module 3).
  const watchedRef = useRef(false);
  useEffect(() => {
    if (!active) {
      watchedRef.current = false;
      return;
    }
    const iv = setInterval(() => {
      if (watchedRef.current) return;
      try {
        const t = player.currentTime ?? 0;
        const dur = player.duration || (item.durationMs > 0 ? item.durationMs / 1000 : 0);
        if (t >= 5 || (dur > 0 && t / dur >= 0.7)) {
          watchedRef.current = true;
          onWatched(item.id);
        }
      } catch {
        /* player not ready */
      }
    }, 1000);
    return () => clearInterval(iv);
  }, [active, item.id, item.durationMs, player, onWatched, currentIndex]);

  // ENGINE 6: 9:16 reels → floating mini-window on Home/app-switch; the
  // native RemoteActions (rewind/toggle/next) drive THIS player while owned.
  useEffect(() => {
    if (!active) return;
    setPipOwner('feed');
    void btPlayer.setPiPContext(player.playing, 9, 16);
    const playingSub = player.addListener('playingChange', () => {
      void btPlayer.setPiPContext(player.playing, 9, 16);
    });
    const pipSub = btPlayer.onPipAction((e) => {
      if (getPipOwner() !== 'feed' || !active) return;
      if (e.action === 'toggle') {
        if (player.playing) player.pause();
        else player.play();
      } else if (e.action === 'rewind') {
        player.seekBy(-10000);
      } else if (e.action === 'next') {
        onNext?.();
      }
    });
    return () => {
      playingSub.remove();
      pipSub.remove();
      void btPlayer.setPiPContext(false, 9, 16);
      if (getPipOwner() === 'feed') setPipOwner(null);
    };
  }, [active, player, onNext]);

  const isWeb = item.uri.includes('youtube.com') || item.uri.includes('youtu.be');
  const poster = posterFor(item);

  return (
    <Animated.View entering={FadeIn.duration(220)} style={styles.playerWrap}>
      {/* Poster / thumbnail layer — always painted under the player. The WebView
          and TextureView are transparent until their first frame, so the feed
          shows a real picture instead of a black hole while loading, and the
          image stays visible if the stream turns out to be audio-only. */}
      {poster ? (
        <Image source={{ uri: poster }} style={StyleSheet.absoluteFill} resizeMode="cover" pointerEvents="none" />
      ) : null}
      {isWeb ? (
        <WebView
          source={{ uri: embedUrl(item.uri) }}
          style={styles.webview}
          userAgent={CHROME_UA}
          sharedCookiesEnabled
          domStorageEnabled
          injectedJavaScript={YT_CHROME_CSS}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
        />
      ) : (
        <VideoView
          player={player}
          style={styles.video}
          nativeControls={false}
          contentFit="cover"
          surfaceType="textureView"
        />
      )}
      {active && caption && (caption.original || caption.translated) ? (
        <View style={styles.captionBox} pointerEvents="none">
          {caption.translated ? (
            <Text style={styles.captionMain}>{caption.translated}</Text>
          ) : null}
          {caption.translated && caption.original ? (
            <Text style={styles.captionSub}>{caption.original}</Text>
          ) : null}
        </View>
      ) : null}

      <View style={styles.overlayMeta} pointerEvents="none">
        <Text style={styles.creator}>{offline ? item.creator : `@${item.creator}`}</Text>
        <Text style={styles.itemTitle}>{item.title}</Text>
        <View style={styles.topicTag}>
          <Text style={styles.topicTagText}>{item.topic.toUpperCase()}</Text>
        </View>
      </View>

      {/* floating PIN / GHOST (Module 3) */}
      <View style={styles.floatBtns}>
        <Pressable style={styles.floatBtn} onPress={onTogglePin}>
          <Ionicons name={pinned ? 'lock-closed' : 'lock-open-outline'} size={16} color={pinned ? colors.success : colors.cyan} />
          <Text style={[styles.floatText, pinned && { color: colors.success }]}>{pinned ? 'PINNED' : 'PIN'}</Text>
        </Pressable>
        <Pressable
          style={styles.floatBtn}
          onPress={() => enterGhostMode(item.uri, item.title, item.creator, 0)}
        >
          <Ionicons name="headset-outline" size={17} color={colors.cyan} />
          <Text style={styles.floatText}>GHOST</Text>
        </Pressable>
        <Pressable style={styles.floatBtn} onPress={() => void btPlayer.enterPip()}>
          <Ionicons name="pie-chart-outline" size={17} color={colors.accent} />
          <Text style={styles.floatText}>PiP</Text>
        </Pressable>
        <Pressable style={styles.floatBtn} onPress={onToggleTranslate}>
          <Ionicons
            name="language"
            size={17}
            color={translateOn ? colors.accent : colors.textDim}
          />
          <Text style={[styles.floatText, translateOn && { color: colors.accent }]}>
            {translateOn ? 'TRANS ON' : 'TRANSLATE'}
          </Text>
        </Pressable>
      </View>
    </Animated.View>
  );
}

function TopicChips({
  topic,
  custom,
  onSelect,
  onRemove,
}: {
  topic: string;
  custom?: string[];
  onSelect: (t: string) => void;
  onRemove?: (t: string) => void;
}) {
  return (
    <View style={styles.chipsRow}>
      {[...TOPICS, ...(custom ?? [])].map((t) => (
        <Pressable
          key={t}
          onPress={() => onSelect(t)}
          onLongPress={() => onRemove?.(t)}
          style={[styles.chip, topic === t && styles.chipActive]}
        >
          <Text style={[styles.chipText, topic === t && styles.chipTextActive]}>{t}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Compact `topic → found → added (url ok/fail)` line for the diagnostics box. */
function refillNoteLabel(note?: string): string {
  if (!note) return '';
  try {
    const n = JSON.parse(note) as {
      fetched?: number;
      resolveOk?: number;
      resolveFail?: number;
      added?: number;
      topic?: string;
      error?: string;
    };
    const total = (n.resolveOk ?? 0) + (n.resolveFail ?? 0);
    const summary = ` · ${n.topic ?? ''}: ${n.fetched ?? 0} found → ${n.added ?? 0} added (url ${n.resolveOk ?? 0}/${total})`;
    return n.error ? `${summary} · ${n.error}` : summary;
  } catch {
    return '';
  }
}

function fallbackUrl(topic: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${topic} mix`)}`;
}

function embedUrl(url: string): string {
  const yt = url.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{6,})/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}?autoplay=1&playsinline=1`;
  return url;
}

/** Feed thumbnail: resolver poster when present, else the YouTube still. */
function posterFor(item: FeedItem): string | undefined {
  if (item.posterUri) return item.posterUri;
  const yt = item.uri.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{6,})/);
  if (yt) return `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
  return undefined;
}

/**
 * YouTube ships a persistent `Home | Shorts | You` pivot bar (mobile markup)
 * and desktop masthead/guide chrome that would float over the feed. Injected
 * once after load, it strips all of it so the feed stays edge-to-edge.
 */
const YT_CHROME_CSS = `
(() => {
  const style = document.createElement('style');
  style.textContent = \`
    ytm-pivot-bar-renderer, .pivot-bar, .pivot-bar-item,
    ytm-mobile-topbar-renderer, ytm-slim-video-action-bar-renderer,
    #masthead-container, #guide-container, ytd-mini-guide-renderer,
    ytd-browse-header-renderer, ytd-watch-flexy #secondary,
    ytd-comments-entry-point-renderer, ytm-related-chip-cloud-renderer {
      display: none !important;
      visibility: hidden !important;
      height: 0 !important;
      max-height: 0 !important;
    }
    // Page background MUST stay transparent: the WebView's own surface sits in
    // front of the HTML5 video surface. An opaque page/WebView background is
    // the classic "audio plays, video black" bug on Android — the poster image
    // behind the WebView shows through until the video paints.
    html, body { background: transparent !important; margin: 0 !important; }
  \`;
  document.documentElement.appendChild(style);
  return true;
})();
`;

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  topBar: { gap: 6, paddingBottom: 6 },

  menuBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  menuDot: { width: 7, height: 7, borderRadius: 4 },
  menuSource: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, color: colors.textDim },
  menuTopic: {
    flex: 1,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.2,
    color: colors.accent,
    textAlign: 'right',
  },
  menuBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 7, 9, 0.86)',
    justifyContent: 'flex-start',
    paddingTop: 70,
    paddingHorizontal: 16,
  },
  menuCard: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    gap: 8,
  },
  menuTitle: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.6, color: colors.text },
  menuSection: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    letterSpacing: 1.4,
    color: colors.textFaint,
    marginTop: 6,
  },
  menuGap: { height: 2 },
  diagBox: {
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 10,
    gap: 4,
  },
  diagLine: { fontFamily: fonts.mono, fontSize: 10, color: colors.textDim, lineHeight: 14 },
  diagErr: { fontFamily: fonts.mono, fontSize: 9.5, color: colors.danger, lineHeight: 13 },
  refillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 11,
  },
  refillBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.4, color: colors.bg },
  topicAddRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  topicAddInput: {
    flex: 1,
    fontFamily: fonts.monoRegular,
    fontSize: 12,
    color: colors.text,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  topicAddBtn: {
    paddingHorizontal: 16,
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  topicAddBtnText: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1, color: colors.accent },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingBottom: 80, paddingHorizontal: 24 },
  centerText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.4, color: colors.textFaint, textAlign: 'center' },
  centerHint: { fontFamily: fonts.monoRegular, fontSize: 9, letterSpacing: 1, color: colors.textFaint, textAlign: 'center' },

  sourceToggle: {
    flexDirection: 'row',
    marginHorizontal: 16,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 3,
    gap: 3,
  },
  sourceSeg: { flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: radius.pill },
  sourceSegOn: { backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent },
  sourceSegOffline: { backgroundColor: 'rgba(0, 229, 255, 0.12)', borderWidth: 1, borderColor: colors.cyan },
  sourceText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.2, color: colors.textDim },
  sourceTextOn: { color: colors.accent },
  sourceTextOffline: { color: colors.cyan },

  poolPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  poolDot: { width: 6, height: 6, borderRadius: 3 },
  poolPillText: { fontFamily: fonts.mono, fontSize: 8.5, letterSpacing: 0.8, color: colors.textDim },

  badgeRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 16, justifyContent: 'center' },
  connBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  connYt: { borderColor: 'rgba(61, 220, 132, 0.5)' },
  connActive: { backgroundColor: colors.surfaceRaised },
  connText: { fontFamily: fonts.mono, fontSize: 8, letterSpacing: 0.8, color: colors.textFaint },

  chipsRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 16, paddingBottom: 4, flexWrap: 'wrap' },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  chipActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1, color: colors.textDim },
  chipTextActive: { color: colors.accent },

  pager: { flex: 1, marginHorizontal: 16, borderRadius: radius.lg, overflow: 'hidden' },
  page: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.lg, overflow: 'hidden' },
  playerWrap: { flex: 1 },
  video: { flex: 1 },
  overlayMeta: { position: 'absolute', left: 14, bottom: 18, right: 90, gap: 4 },
  creator: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.2, color: colors.cyan },
  itemTitle: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.text },
  topicTag: {
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: colors.accentSoft,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  topicTagText: { fontFamily: fonts.mono, fontSize: 8, letterSpacing: 1.2, color: colors.accent },

  floatBtns: { position: 'absolute', right: 10, bottom: 18, gap: 8, alignItems: 'center' },
  floatBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    width: 46,
    paddingVertical: 7,
    borderRadius: radius.md,
    backgroundColor: 'rgba(6, 7, 9, 0.72)',
    borderWidth: 1,
    borderColor: colors.glassBorder,
  },
  floatText: { fontFamily: fonts.mono, fontSize: 7.5, letterSpacing: 0.8, color: colors.textDim },

  toast: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.accent,
    zIndex: 70,
  },
  toastText: { fontFamily: fonts.mono, fontSize: 9.5, letterSpacing: 1.2, color: colors.accent },


  fallback: { flex: 1, marginHorizontal: 16, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.surface },
  fallbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: colors.surfaceRaised,
  },
  fallbackText: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1, color: colors.warn },

  webPage: { marginBottom: 8 },
  webview: { flex: 1, backgroundColor: 'transparent' },
  webLoading: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: colors.bg,
  },
  webLoadingText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.6, color: colors.textFaint },
  webGhostHint: { position: 'absolute', left: 12, bottom: 12 },
  webGhostText: {
    fontFamily: fonts.mono,
    fontSize: 8.5,
    letterSpacing: 1.2,
    color: colors.accent,
    backgroundColor: 'rgba(6, 7, 9, 0.7)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },

  captionBox: {
    position: 'absolute',
    left: 16,
    right: 90,
    bottom: 130,
    alignItems: 'center',
    gap: 3,
  },
  captionMain: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: '#FF6B00',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.9)',
    textShadowRadius: 8,
    textShadowOffset: { width: 0, height: 2 },
  },
  captionSub: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.9)',
    textShadowRadius: 8,
    textShadowOffset: { width: 0, height: 2 },
  },
});