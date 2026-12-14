import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import PagerView from 'react-native-pager-view';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import Animated, { FadeIn } from 'react-native-reanimated';
import { TOPICS, useFeed, type FeedItem } from '../stores/feedStore';
import { useSettings } from '../stores/settingsStore';
import { resolveFeed, fetchTopic } from '../services/streamResolver';
import { btPlayer } from '../native/btPlayer';
import { enterGhostMode, getPipOwner, setPipOwner } from '../hooks/useEngine';
import { useIdentify, IdentifyFab } from '../components/IdentifyFab';
import { useLiveCaptions, prepareTranslation, type Caption } from '../services/translate';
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
 * FEED — online resolver / signed-in Shorts & TikTok sources, or the 100%
 * offline rolling pool (`UNWATCHED_READY` rows from SQLite). Look-ahead
 * candidates feed the native WorkManager prefetcher; every page change runs
 * the exact "10 videos ahead" auto-delete sweep.
 */
export function FeedScreen() {
  const { items, topic, loading, error, resolverOk } = useFeed();
  const setTopic = useFeed((s) => s.setTopic);
  const prebufferCount = useSettings((s) => s.prebufferCount);
  const poolDataMode = useSettings((s) => s.poolDataMode);
  const ytConnected = useSettings((s) => s.youtubeConnected);
  const ttConnected = useSettings((s) => s.tiktokConnected);
  const feedWebSource = useSettings((s) => s.feedWebSource);
  const streamResolverUrl = useSettings((s) => s.streamResolverUrl);
  const setSetting = useSettings((s) => s.set);
  const { height } = useWindowDimensions();
  const pageRef = useRef<PagerView>(null);
  const [page, setPage] = useState(0);
  const [topH, setTopH] = useState(150);

  // — rolling pool state —
  const [source, setSource] = useState<'ONLINE' | 'OFFLINE'>('ONLINE');
  const [pool, setPool] = useState<PoolStats | null>(null);
  const [offlineItems, setOfflineItems] = useState<FeedItem[]>([]);
  const [loadingOffline, setLoadingOffline] = useState(false);
  const [pinnedMap, setPinnedMap] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [authService, setAuthService] = useState<'youtube' | 'tiktok' | null>(null);
  const lastRefillRef = useRef(0);
  const topicCycleRef = useRef(0);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 2200);
  };

  // Resolve once per selected topic / URL. Keep feed loading owned by this
  // screen so the home route cannot race a second request against it. Debounce
  // URL edits in Settings; the final saved URL immediately refreshes BT Feed.
  useEffect(() => {
    setPage(0);
    pageRef.current?.setPageWithoutAnimation(0);
    const timer = setTimeout(() => void resolveFeed(topic), 350);
    return () => clearTimeout(timer);
  }, [topic, streamResolverUrl]);

  // Offline-pool maintenance is independent of the online feed resolver.
  useEffect(() => {
    void btPlayer.poolKickRefill().catch(() => {});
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

  // Module 3 — refill loop: native asks for fresh candidates on reconnect /
  // deficit; we rotate topics silently (never disturbs the visible feed).
  useEffect(() => {
    const sub = btPlayer.onPoolNeedsRefill(() => {
      if (poolDataMode === 'WIFI_ONLY') return;
      const now = Date.now();
      if (now - lastRefillRef.current < 4000) return;
      lastRefillRef.current = now;
      const t = TOPICS[topicCycleRef.current % TOPICS.length];
      topicCycleRef.current++;
      void fetchTopic(t).then((more) => {
        const cands = more.map(toCandidate).filter((c): c is NonNullable<typeof c> => c != null);
        if (cands.length > 0) void btPlayer.poolAddCandidates(cands).catch(() => {});
      });
    });
    return () => sub.remove();
  }, [poolDataMode]);

  // Look-ahead injection: AGGRESSIVE feeds everything resolved; SMART only
  // the next 10; WIFI_ONLY never injects (zero background downloads).
  useEffect(() => {
    if (source !== 'ONLINE' || !resolverOk || items.length === 0) return;
    if (poolDataMode === 'WIFI_ONLY') return;
    const slice = poolDataMode === 'SMART_MOBILE' ? items.slice(page + 1, page + 11) : items;
    const cands = slice.map(toCandidate).filter((c): c is NonNullable<typeof c> => c != null);
    if (cands.length > 0) void btPlayer.poolAddCandidates(cands).catch(() => {});
  }, [items, page, source, resolverOk, poolDataMode]);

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

  const current: FeedItem | undefined = source === 'OFFLINE' ? undefined : items[page];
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
  // FeedScreen is a nested workspace (not a navigator screen). Calling
  // useIsFocused here can throw when this component is rendered outside a
  // NavigationContainer, taking down the whole app. Its lifetime already tracks
  // the selected workspace, so translation follows the explicit user toggle.
  const liveCaption = useLiveCaptions(translateOn, '');

  const prebufferUris = useMemo(() => {
    if (source !== 'ONLINE' || !resolverOk) return [];
    return items.slice(page + 1, page + 1 + Math.max(0, prebufferCount)).map((i) => i.uri);
  }, [items, page, prebufferCount, resolverOk, source]);

  const markWatched = (videoId: string) => {
    void btPlayer.poolMarkWatched(videoId, page).catch(() => {});
  };

  const togglePin = (videoId: string) => {
    const next = !pinnedMap[videoId];
    setPinnedMap((m) => ({ ...m, [videoId]: next }));
    void btPlayer.poolSetPinned(videoId, next).catch(() => {});
    showToast(next ? 'PINNED — VAULT PROTECTED' : 'UNPINNED');
  };

  const saveNow = (item: FeedItem) => {
    const videoId = toCandidate(item)?.videoId;
    if (!videoId) return;
    showToast('SAVING…');
    void btPlayer
      .poolSaveNow({
        videoId,
        url: item.uri,
        title: item.title,
        creator: item.creator,
        topic: item.topic,
        durationMs: item.durationMs,
      })
      .then((status) => {
        showToast(status === 'UNWATCHED_READY' || status === 'ALREADY_READY' ? 'SAVED TO OFFLINE POOL' : `SAVE ${status}`);
        if (status === 'UNWATCHED_READY') void btPlayer.poolKickRefill().catch(() => {});
      })
      .catch(() => showToast('SAVE FAILED'));
  };

  // — signed-in web sources (Module 1) —
  const webSourceUrl =
    feedWebSource === 'youtube' && ytConnected
      ? 'https://www.youtube.com/shorts'
      : feedWebSource === 'tiktok' && ttConnected
        ? 'https://www.tiktok.com/foryou'
        : null;

  // ===== offline vault =====
  if (source === 'OFFLINE') {
    return (
      <View style={styles.wrap}>
        <View style={styles.topBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
          <SourceToggle source={source} onSwitch={switchSource} ready={pool?.ready ?? 0} />
          <PoolPill pool={pool} />
          <TopicChips topic={topic} onSelect={setTopic} />
        </View>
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

        {toast ? (
          <View style={styles.toast}>
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        ) : null}
        {authService ? <AuthWebView service={authService} onClose={() => setAuthService(null)} /> : null}
      </View>
    );
  }

  // ===== loading / empty =====
  if (loading && items.length === 0 && !webSourceUrl) {
    return (
      <View style={styles.wrap}>
        <View style={styles.topBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
          <SourceToggle source={source} onSwitch={switchSource} ready={pool?.ready ?? 0} />
          <PoolPill pool={pool} />
          <TopicChips topic={topic} onSelect={setTopic} />
        </View>
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.centerText}>RESOLVING STREAM…</Text>
        </View>
      </View>
    );
  }

  // ===== signed-in YouTube Shorts / TikTok For You (Module 1) =====
  if (webSourceUrl) {
    return (
      <View style={styles.wrap}>
        <View style={styles.topBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
          <SourceToggle source={source} onSwitch={switchSource} ready={pool?.ready ?? 0} />
          <PoolPill pool={pool} />
          <View style={styles.badgeRow}>
            <ConnectionBadge
              service="youtube"
              connected={ytConnected}
              active={feedWebSource === 'youtube'}
              onPress={() => {
                if (ytConnected) setSetting('feedWebSource', 'youtube');
                else setAuthService('youtube');
              }}
            />
            <ConnectionBadge
              service="tiktok"
              connected={ttConnected}
              active={feedWebSource === 'tiktok'}
              onPress={() => {
                if (ttConnected) setSetting('feedWebSource', 'tiktok');
                else setAuthService('tiktok');
              }}
            />
          </View>
        </View>
        <View style={[styles.pager, styles.webPage]}>
          <WebView
            source={{ uri: webSourceUrl }}
            style={styles.webview}
            userAgent={CHROME_UA}
            sharedCookiesEnabled
            domStorageEnabled
            databaseEnabled
            injectedJavaScript={YT_CHROME_CSS}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.webLoading}>
                <ActivityIndicator color={colors.accent} />
              </View>
            )}
          />
          <View style={styles.webGhostHint} pointerEvents="none">
            <Text style={styles.webGhostText}>
              {feedWebSource === 'youtube' ? 'YOUTUBE SHORTS · PERSONAL FEED' : 'TIKTOK FOR YOU · PERSONAL FEED'}
            </Text>
          </View>
        </View>
        {toast ? (
          <View style={styles.toast}>
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        ) : null}
        {authService ? <AuthWebView service={authService} onClose={() => setAuthService(null)} /> : null}
      </View>
    );
  }

  // ===== resolver offline fallback =====
  if (!resolverOk && items.length === 0) {
    return (
      <View style={styles.wrap}>
        <View style={styles.topBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
          <SourceToggle source={source} onSwitch={switchSource} ready={pool?.ready ?? 0} />
          <PoolPill pool={pool} />
          <View style={styles.badgeRow}>
            <ConnectionBadge
              service="youtube"
              connected={ytConnected}
              active={feedWebSource === 'youtube'}
              onPress={() => {
                if (ytConnected) setSetting('feedWebSource', 'youtube');
                else setAuthService('youtube');
              }}
            />
            <ConnectionBadge
              service="tiktok"
              connected={ttConnected}
              active={feedWebSource === 'tiktok'}
              onPress={() => {
                if (ttConnected) setSetting('feedWebSource', 'tiktok');
                else setAuthService('tiktok');
              }}
            />
          </View>
          <TopicChips topic={topic} onSelect={setTopic} />
        </View>
        <View style={styles.fallback}>
          <View style={styles.fallbackBanner}>
            <Ionicons name="globe-outline" size={13} color={colors.warn} />
            <Text style={styles.fallbackText}>RESOLVER OFFLINE — WEBVIEW FALLBACK</Text>
          </View>
          <WebView
            source={{ uri: fallbackUrl(topic) }}
            style={styles.webview}
            injectedJavaScript={YT_CHROME_CSS}
            userAgent={CHROME_UA}
            sharedCookiesEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.webLoading}>
                <ActivityIndicator color={colors.accent} />
              </View>
            )}
          />
        </View>
        {authService ? <AuthWebView service={authService} onClose={() => setAuthService(null)} /> : null}
      </View>
    );
  }

  if (items.length === 0) {
    return (
      <View style={styles.wrap}>
        <View style={styles.topBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
          <SourceToggle source={source} onSwitch={switchSource} ready={pool?.ready ?? 0} />
          <PoolPill pool={pool} />
          <TopicChips topic={topic} onSelect={setTopic} />
        </View>
        <View style={styles.center}>
          <Ionicons name="albums-outline" size={40} color={colors.textFaint} />
          <Text style={styles.centerText}>
            {error ? `FEED ERROR: ${error.toUpperCase()}` : 'NO ITEMS FOR THIS TOPIC'}
          </Text>
          <Text style={styles.centerHint}>CONFIGURE A STREAM RESOLVER URL IN SETTINGS</Text>
        </View>
      </View>
    );
  }

  // ===== main online pager =====
  return (
    <View style={styles.wrap}>
      <View style={styles.topBar} onLayout={(e) => setTopH(e.nativeEvent.layout.height)}>
        <SourceToggle source={source} onSwitch={switchSource} ready={pool?.ready ?? 0} />
        <PoolPill pool={pool} />
        <View style={styles.badgeRow}>
          <ConnectionBadge
            service="youtube"
            connected={ytConnected}
            active={feedWebSource === 'youtube'}
            onPress={() => {
              if (ytConnected) setSetting('feedWebSource', 'youtube');
              else setAuthService('youtube');
            }}
          />
          <ConnectionBadge
            service="tiktok"
            connected={ttConnected}
            active={feedWebSource === 'tiktok'}
            onPress={() => {
              if (ttConnected) setSetting('feedWebSource', 'tiktok');
              else setAuthService('tiktok');
            }}
          />
        </View>
        <TopicChips topic={topic} onSelect={setTopic} />
      </View>

      <PagerView
        ref={pageRef}
        style={styles.pager}
        orientation="vertical"
        overdrag
        onPageSelected={(e) => onPageSelected(e.nativeEvent.position)}
      >
        {items.map((item) => (
          <View key={item.id} style={[styles.page, { height: height - topH - 16 }]}>
            <FeedPlayer
              item={item}
              active={item.id === current?.id}
              currentIndex={page}
              onWatched={markWatched}
              pinned={!!pinnedMap[item.id]}
              onTogglePin={() => togglePin(item.id)}
              onSave={() => saveNow(item)}
              offline={false}
              onNext={() => onPageSelected(Math.min(page + 1, shownItems.length - 1))}
              caption={liveCaption}
              translateOn={translateOn}
              onToggleTranslate={toggleTranslate}
            />
          </View>
        ))}
      </PagerView>

      {/* Native pre-buffer strip — hidden prepared players for the next items. */}
      <View style={styles.prebuffer} pointerEvents="none">
        {prebufferUris.map((uri) => (
          <PrebufferPlayer key={uri} uri={uri} />
        ))}
      </View>

      {toast ? (
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}
      {authService ? <AuthWebView service={authService} onClose={() => setAuthService(null)} /> : null}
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
  service,
  connected,
  active,
  onPress,
}: {
  service: 'youtube' | 'tiktok';
  connected: boolean;
  active: boolean;
  onPress: () => void;
}) {
  const isYt = service === 'youtube';
  return (
    <Pressable
      style={[
        styles.connBadge,
        connected && (isYt ? styles.connYt : styles.connTt),
        active && styles.connActive,
      ]}
      onPress={onPress}
    >
      <Ionicons
        name={isYt ? 'logo-youtube' : 'logo-tiktok'}
        size={11}
        color={connected ? (isYt ? colors.success : colors.cyan) : colors.textFaint}
      />
      <Text
        style={[
          styles.connText,
          connected && { color: isYt ? colors.success : colors.cyan },
        ]}
      >
        {connected ? (isYt ? 'YOUTUBE CONNECTED' : 'TIKTOK CONNECTED') : isYt ? 'SIGN IN YOUTUBE' : 'SIGN IN TIKTOK'}
      </Text>
    </Pressable>
  );
}

/** Map a feed item to a pool candidate (videoId parsed from the stream URL). */
function toCandidate(item: FeedItem): {
  videoId: string;
  url: string;
  title: string;
  creator: string;
  topic: string;
  durationMs: number;
} | null {
  if (!item.uri) return null;
  const videoId = item.uri.match(/([\w-]{11})/)?.[1] ?? item.id;
  if (!videoId) return null;
  return {
    videoId,
    url: item.uri,
    title: item.title,
    creator: item.creator,
    topic: item.topic,
    durationMs: item.durationMs,
  };
}

function FeedPlayer({
  item,
  active,
  currentIndex,
  onWatched,
  pinned,
  onTogglePin,
  onSave,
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
  onSave?: () => void;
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

  const isWeb = item.uri.includes('youtube.com') || item.uri.includes('youtu.be') || item.uri.includes('tiktok.com');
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

      {/* floating SAVE / PIN / GHOST (Module 3) */}
      <View style={styles.floatBtns}>
        {!offline && onSave ? (
          <Pressable style={styles.floatBtn} onPress={onSave}>
            <Ionicons name="download-outline" size={17} color={colors.accent} />
            <Text style={styles.floatText}>SAVE</Text>
          </Pressable>
        ) : null}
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

/** Hidden players that prepare the next videos without rendering them. */
function PrebufferPlayer({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.pause(); // prepare/buffer only
  });
  return (
    <View style={styles.hidden}>
      <VideoView player={player} style={styles.hidden} surfaceType="textureView" />
    </View>
  );
}

function TopicChips({ topic, onSelect }: { topic: string; onSelect: (t: string) => void }) {
  return (
    <View style={styles.chipsRow}>
      {TOPICS.map((t) => (
        <Pressable
          key={t}
          onPress={() => onSelect(t)}
          style={[styles.chip, topic === t && styles.chipActive]}
        >
          <Text style={[styles.chipText, topic === t && styles.chipTextActive]}>{t}</Text>
        </Pressable>
      ))}
    </View>
  );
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
    ytd-comments-entry-point-renderer, ytm-related-chip-cloud-renderer,
    .tiktok-web-player div[class*="open-app"],
    .tiktok-web-player div[class*="download-bar"] {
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
  connTt: { borderColor: 'rgba(0, 229, 255, 0.5)' },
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

  prebuffer: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' },
  hidden: { width: 1, height: 1 },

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
    backgroundColor: colors.bg,
  },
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