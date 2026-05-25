import { create } from "zustand";
import { persist } from "zustand/middleware";

export type TradingMode = "sandbox" | "live";

interface TradingModeState {
  mode: TradingMode;
  activeAccountId: string | null;
  setMode: (mode: TradingMode) => void;
  setAccount: (id: string, mode: TradingMode) => void;
}

export const useTradingModeStore = create<TradingModeState>()(
  persist(
    (set) => ({
      mode: "sandbox",
      activeAccountId: null,
      setMode: (mode) => set({ mode }),
      setAccount: (id, mode) => {
        if (typeof document !== "undefined") {
          document.cookie = `active-account-id=${encodeURIComponent(id)}; path=/; SameSite=Lax; Max-Age=31536000`;
        }
        set({ activeAccountId: id, mode });
      },
    }),
    { name: "trading-mode" },
  ),
);
