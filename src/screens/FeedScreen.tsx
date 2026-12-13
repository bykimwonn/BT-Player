import React, { useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import PagerView from 'react-native-pager-view';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import Animated, { FadeIn } from 'react-native-reanimated';
import { TOPICS, useFeed, type FeedItem } from '../stores/feedStore';
import { useSettings } from '../stores/settingsStore';
import { resolveFeed } from '../services/streamResolver';
import { colors, fonts, radius } from '../theme';

/**
 * FEED — vertical snap pager, topic chips, configurable stream resolver with
 * WebView / YouTube-embed fallback, and native pre-buffering of the next
 * `prebufferCount` videos via hidden players.
 */
export function FeedScreen() {
  const { items, topic, loading, error, resolverOk } = useFeed();
  const setTopic = useFeed((s) => s.setTopic);
  const prebufferCount = useSettings((s) => s.prebufferCount);
  const { height } = useWindowDimensions();
  const pageRef = useRef<PagerView>(null);
  const [page, setPage] = React.useState(0);

  useEffect(() => {
    void resolveFeed(topic);
  }, [topic]);

  const current: FeedItem | undefined = items[page];

  // Pre-buffer the next N videos natively (hidden prepared players).
  const prebufferUris = useMemo(() => {
    if (!resolverOk) return [];
    return items.slice(page + 1, page + 1 + Math.max(0, prebufferCount)).map((i) => i.uri);
  }, [items, page, prebufferCount, resolverOk]);

  if (loading && items.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
        <Text style={styles.centerText}>RESOLVING STREAM…</Text>
      </View>
    );
  }

  // Resolver fallback — embed the topic in a WebView / YouTube-embed route.
  if (!resolverOk && items.length === 0) {
    return (
      <View style={styles.wrap}>
        <TopicChips topic={topic} onSelect={setTopic} />
        <View style={styles.fallback}>
          <View style={styles.fallbackBanner}>
            <Ionicons name="globe-outline" size={13} color={colors.warn} />
            <Text style={styles.fallbackText}>RESOLVER OFFLINE — WEBVIEW FALLBACK</Text>
          </View>
          <WebView
            source={{ uri: fallbackUrl(topic) }}
            style={styles.webview}
            injectedJavaScript={YT_CHROME_CSS}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.webviewLoading}>
                <ActivityIndicator color={colors.accent} />
              </View>
            )}
          />
        </View>
      </View>
    );
  }

  if (items.length === 0) {
    return (
      <View style={styles.center}>
        <Ionicons name="albums-outline" size={40} color={colors.textFaint} />
        <Text style={styles.centerText}>
          {error ? `FEED ERROR: ${error.toUpperCase()}` : 'NO ITEMS FOR THIS TOPIC'}
        </Text>
        <Text style={styles.centerHint}>CONFIGURE A STREAM RESOLVER URL IN SETTINGS</Text>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <TopicChips topic={topic} onSelect={setTopic} />
      <PagerView
        ref={pageRef}
        style={styles.pager}
        orientation="vertical"
        overdrag
        onPageSelected={(e) => setPage(e.nativeEvent.position)}
      >
        {items.map((item) => (
          <View key={item.id} style={[styles.page, { height: height - 190 }]}>
            <FeedPlayer item={item} active={item.id === current?.id} />
          </View>
        ))}
      </PagerView>

      {/* Native pre-buffer strip — hidden prepared players for the next items. */}
      <View style={styles.prebuffer} pointerEvents="none">
        {prebufferUris.map((uri) => (
          <PrebufferPlayer key={uri} uri={uri} />
        ))}
      </View>
    </View>
  );
}

function FeedPlayer({ item, active }: { item: FeedItem; active: boolean }) {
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

  if (item.uri.includes('youtube.com') || item.uri.includes('youtu.be')) {
    return (
      <View style={styles.fallback}>
        <WebView
          source={{ uri: embedUrl(item.uri) }}
          style={styles.webview}
          injectedJavaScript={YT_CHROME_CSS}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
        />
        <View style={styles.overlayMeta}>
          <Text style={styles.creator}>{item.creator}</Text>
          <Text style={styles.itemTitle}>{item.title}</Text>
        </View>
      </View>
    );
  }

  return (
    <Animated.View entering={FadeIn.duration(220)} style={styles.playerWrap}>
      <VideoView
        player={player}
        style={styles.video}
        nativeControls={false}
        contentFit="cover"
        surfaceType="textureView"
      />
      <View style={styles.overlayMeta} pointerEvents="none">
        <Text style={styles.creator}>@{item.creator}</Text>
        <Text style={styles.itemTitle}>{item.title}</Text>
        <View style={styles.topicTag}>
          <Text style={styles.topicTagText}>{item.topic.toUpperCase()}</Text>
        </View>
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
    html, body { background: #060709 !important; margin: 0 !important; }
  \`;
  document.documentElement.appendChild(style);
  return true;
})();
`;

function fallbackUrl(topic: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${topic} mix`)}`;
}

function embedUrl(url: string): string {
  const yt = url.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{6,})/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}?autoplay=1&playsinline=1`;
  return url;
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingBottom: 80, paddingHorizontal: 24 },
  centerText: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.4, color: colors.textFaint, textAlign: 'center' },
  centerHint: { fontFamily: fonts.monoRegular, fontSize: 9, letterSpacing: 1, color: colors.textFaint, textAlign: 'center' },
  chipsRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 16, paddingBottom: 10, flexWrap: 'wrap' },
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
  overlayMeta: { position: 'absolute', left: 14, bottom: 18, right: 14, gap: 4 },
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
  webview: { flex: 1, backgroundColor: colors.bg },
  webviewLoading: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
});
