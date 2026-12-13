import { create } from 'zustand';

export type FeedItem = {
  id: string;
  uri: string;
  title: string;
  creator: string;
  topic: string;
  durationMs: number;
  posterUri?: string;
};

export const TOPICS = ['For You', 'Amapiano', 'Tech & AI', 'Chess', 'Saved Creators'] as const;

type FeedState = {
  items: FeedItem[];
  topic: string;
  loading: boolean;
  error: string | null;
  /** Whether the resolver returned a usable stream list (else WebView fallback). */
  resolverOk: boolean;
  loadedCount: number;
};

type FeedActions = {
  setItems: (items: FeedItem[]) => void;
  setTopic: (topic: string) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setResolverOk: (ok: boolean) => void;
  markLoaded: () => void;
};

export const useFeed = create<FeedState & FeedActions>((set, get) => ({
  items: [],
  topic: 'For You',
  loading: false,
  error: null,
  resolverOk: true,
  loadedCount: 0,
  setItems: (items) => set({ items, loading: false, error: null, loadedCount: 0 }),
  setTopic: (topic) => set({ topic }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error, loading: false }),
  setResolverOk: (resolverOk) => set({ resolverOk }),
  markLoaded: () => set({ loadedCount: get().loadedCount + 1 }),
}));
