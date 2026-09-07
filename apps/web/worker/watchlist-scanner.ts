import { getMostActiveMarketSymbols } from "@/lib/trading-engine/market-active-symbols";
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

async function getScannerSymbols(options: WatchlistScannerOptions): Promise<string[]> {
  const symbolLimit = options.symbolLimit ?? DEFAULT_SYMBOL_LIMIT;

  try {
    const marketSymbols = await getMostActiveMarketSymbols(symbolLimit);
    if (marketSymbols.length > 0) {
      console.debug("[WatchlistScanner] Selected scanner symbols", {
        source: "most-active",
        count: marketSymbols.length,
        symbols: marketSymbols,
      });
      return marketSymbols;
    }

    console.debug("[WatchlistScanner] No most-active market symbols available; falling back to user watchlist", {
      symbolLimit,
    });
  } catch (error) {
    console.error("[WatchlistScanner] Failed to load most-active market symbols; falling back to user watchlist:", error);
  }

  const watchlistSymbols = await getCurrentUserWatchlistSymbols(options.userId, symbolLimit);
  console.debug("[WatchlistScanner] Selected scanner symbols", {
    source: "watchlist",
    count: watchlistSymbols.length,
    symbols: watchlistSymbols,
  });
  return watchlistSymbols;
}

export async function runWatchlistScannerTick(options: WatchlistScannerOptions): Promise<string[]> {
  const symbols = await getScannerSymbols(options);

  for (const symbol of symbols) {
    const scannedAt = new Date();
    const startedAtMs = Date.now();

    try {
      const result = await runShadowAnalysisForSymbol({ userId: options.userId, symbol });
      console.debug("[WatchlistScanner] Symbol scan completed", {
        symbol,
        scannedAt: scannedAt.toISOString(),
        elapsedMs: Date.now() - startedAtMs,
        result: "success",
        recommendation: result.analysis.recommendation,
        confidence: result.analysis.confidence,
        barsUsed: result.dataContext.decisionData.barsUsed,
        newsUsed: result.dataContext.newsUsed,
      });
    } catch (error) {
      console.debug("[WatchlistScanner] Symbol scan completed", {
        symbol,
        scannedAt: scannedAt.toISOString(),
        elapsedMs: Date.now() - startedAtMs,
        result: "error",
        error: error instanceof Error ? error.message : String(error),
      });
      console.error(`[WatchlistScanner] Failed to analyze ${symbol}:`, error);
    }
  }

  return symbols;
}

function scheduleScannerTick(options: WatchlistScannerOptions): void {
  if (tickInFlight) return;

  tickInFlight = true;
  runWatchlistScannerTick(options)
    .catch((error) => {
      console.error("[WatchlistScanner] Poll error:", error);
    })
    .finally(() => {
      tickInFlight = false;
    });
}

export function startWatchlistScanner(options: WatchlistScannerOptions): void {
  if (interval) return;

  runningUserId = options.userId;
  const intervalMs = options.intervalMs ?? DEFAULT_SCAN_INTERVAL_MS;
  const symbolLimit = options.symbolLimit ?? DEFAULT_SYMBOL_LIMIT;

  console.log(`[WatchlistScanner] Starting for user ${options.userId}; polling most-active market symbols every ${intervalMs} ms`);

  const tickOptions = { userId: options.userId, symbolLimit };
  scheduleScannerTick(tickOptions);

  interval = setInterval(() => {
    scheduleScannerTick(tickOptions);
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
