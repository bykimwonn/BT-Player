import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createMMKV } from 'react-native-mmkv';
import type { YtmEntry } from '../services/ytm';

const mmkv = createMMKV({ id: 'bt-player-ytm' });

const mmkvStorage = {
  getItem: (name: string) => mmkv.getString(name) ?? null,
  setItem: (name: string, value: string) => mmkv.set(name, value),
  removeItem: (name: string) => void mmkv.remove(name),
};

export type YtmPlaylist = {
  id: string;
  title: string;
  url: string;
  coverUrl?: string;
  entries: YtmEntry[];
  syncedAt: number;
};

type YtmState = {
  playlists: YtmPlaylist[];
  savePlaylist: (p: YtmPlaylist) => void;
  updateEntries: (id: string, entries: YtmEntry[], coverUrl?: string) => void;
  removePlaylist: (id: string) => void;
};

/**
 * Module 2 — persisted playlist metadata (title, entries, video ids) so the
 * YTM Playlists chip survives restarts and supports one-tap Sync Now.
 */
export const useYtm = create<YtmState>()(
  persist(
    (set, get) => ({
      playlists: [],
      savePlaylist: (p) => {
        const existing = get().playlists.filter((x) => x.id !== p.id);
        set({ playlists: [p, ...existing].slice(0, 60) });
      },
      updateEntries: (id, entries, coverUrl) =>
        set({
          playlists: get().playlists.map((x) =>
            x.id === id
              ? { ...x, entries, coverUrl: coverUrl ?? x.coverUrl, syncedAt: Date.now() }
              : x
          ),
        }),
      removePlaylist: (id) => set({ playlists: get().playlists.filter((x) => x.id !== id) }),
    }),
    {
      name: 'bt-ytm-playlists',
      storage: createJSONStorage(() => mmkvStorage),
      partialize: (s) => ({ playlists: s.playlists }),
    }
  )
);
