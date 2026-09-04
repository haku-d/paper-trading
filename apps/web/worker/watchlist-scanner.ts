import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";

const DEFAULT_SCAN_INTERVAL_MS = 60_000;
const DEFAULT_SYMBOL_LIMIT = 50;

let interval: ReturnType<typeof setInterval> | null = null;
let runningUserId: string | null = null;
let tickInFlight = false;

export type WatchlistScannerOptions = {
  userId: string;
  intervalMs?: number;
  symbolLimit?: number;
};

export async function runWatchlistScannerTick(options: WatchlistScannerOptions): Promise<string[]> {
  const symbols = await getCurrentUserWatchlistSymbols(options.userId, options.symbolLimit ?? DEFAULT_SYMBOL_LIMIT);

  for (const symbol of symbols) {
    try {
      await runShadowAnalysisForSymbol({ userId: options.userId, symbol });
    } catch (error) {
      console.error(`[WatchlistScanner] Failed to analyze ${symbol}:`, error);
    }
  }

  return symbols;
}

export function startWatchlistScanner(options: WatchlistScannerOptions): void {
  if (interval) return;

  runningUserId = options.userId;
  const intervalMs = options.intervalMs ?? DEFAULT_SCAN_INTERVAL_MS;
  const symbolLimit = options.symbolLimit ?? DEFAULT_SYMBOL_LIMIT;

  console.log(`[WatchlistScanner] Starting for user ${options.userId}; polling watchlist every ${intervalMs} ms`);

  interval = setInterval(() => {
    if (tickInFlight) return;
    tickInFlight = true;
    runWatchlistScannerTick({ userId: options.userId, symbolLimit })
      .catch((error) => {
        console.error("[WatchlistScanner] Poll error:", error);
      })
      .finally(() => {
        tickInFlight = false;
      });
  }, intervalMs);

  if (interval.unref) interval.unref();
}

export function stopWatchlistScanner(): void {
  if (!interval) return;

  clearInterval(interval);
  interval = null;
  runningUserId = null;
  tickInFlight = false;
  console.log("[WatchlistScanner] Stopped");
}

export function getWatchlistScannerStatus() {
  return {
    running: Boolean(interval),
    userId: runningUserId,
  };
}
