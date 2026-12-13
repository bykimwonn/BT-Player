import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createMMKV } from 'react-native-mmkv';

const mmkv = createMMKV({ id: 'bt-player-vault' });

const mmkvStorage = {
  getItem: (name: string) => mmkv.getString(name) ?? null,
  setItem: (name: string, value: string) => mmkv.set(name, value),
  removeItem: (name: string) => void mmkv.remove(name),
};

export type VaultItem = {
  id: string;
  uri: string;
  title: string;
  artist: string;
  durationMs: number;
  kind: 'audio' | 'video';
  addedAt: number;
};

type VaultState = {
  items: VaultItem[];
  unlocked: boolean;
};

type VaultActions = {
  add: (item: Omit<VaultItem, 'addedAt'>) => void;
  remove: (id: string) => void;
  setUnlocked: (v: boolean) => void;
};

export const useVault = create<VaultState & VaultActions>()(
  persist(
    (set, get) => ({
      items: [],
      unlocked: false,
      add: (item) => {
        if (get().items.some((i) => i.id === item.id)) return;
        set({ items: [...get().items, { ...item, addedAt: Date.now() }] });
      },
      remove: (id) => set({ items: get().items.filter((i) => i.id !== id) }),
      setUnlocked: (unlocked) => set({ unlocked }),
    }),
    {
      name: 'bt-vault',
      storage: createJSONStorage(() => mmkvStorage),
      partialize: (s) => ({ items: s.items }), // never persist `unlocked`
    }
  )
);
