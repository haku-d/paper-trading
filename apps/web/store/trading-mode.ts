import { create } from "zustand";
import { persist } from "zustand/middleware";

export type TradingMode = "sandbox" | "live";

interface TradingModeState {
  mode: TradingMode;
  setMode: (mode: TradingMode) => void;
}

export const useTradingModeStore = create<TradingModeState>()(
  persist(
    (set) => ({
      mode: "sandbox",
      setMode: (mode) => set({ mode }),
    }),
    { name: "trading-mode" }
  )
);
