import { create } from "zustand";

interface RedisUiState {
  selectedKey: string | null;
  pattern: string;
  setSelectedKey: (key: string | null) => void;
  setPattern: (pattern: string) => void;
  reset: () => void;
}

export const useRedisUi = create<RedisUiState>((set) => ({
  selectedKey: null,
  pattern: "*",
  setSelectedKey: (selectedKey) => set({ selectedKey }),
  setPattern: (pattern) => set({ pattern }),
  reset: () => set({ selectedKey: null, pattern: "*" }),
}));
