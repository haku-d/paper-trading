import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runAutonomousChartSignalForSymbol } from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { getXtseSession, systemClock, type Clock } from "@/lib/trading-engine/xtse-calendar";

const DEFAULT_SCAN_INTERVAL_MS = 60_000;
const DEFAULT_SYMBOL_LIMIT = 50;

let interval: ReturnType<typeof setInterval> | null = null;
let runningUserId: string | null = null;
let tickInFlight = false;

export type WatchlistScannerOptions = {
  userId: string;
  /**
   * Optional account id retained for scheduled account-scoped task payloads.
   * Candidate selection is always limited to the user's watchlist.
   */
  accountId?: string | null;
  intervalMs?: number;
  symbolLimit?: number;
  autonomousPaperEngine?: boolean;
  clock?: Clock;
  enforceMarketHours?: boolean;
};

async function getScannerSymbols(options: WatchlistScannerOptions): Promise<string[]> {
  const symbolLimit = options.symbolLimit ?? DEFAULT_SYMBOL_LIMIT;
  const watchlistSymbols = await getCurrentUserWatchlistSymbols(options.userId, symbolLimit);

  console.debug("[WatchlistScanner] Selected watchlist symbols", {
    source: "watchlist",
    userId: options.userId,
    accountId: options.accountId ?? null,
    count: watchlistSymbols.length,
    symbols: watchlistSymbols,
  });
  return watchlistSymbols;
}

function autonomousResultLogFields(result: Awaited<ReturnType<typeof runAutonomousChartSignalForSymbol>>) {
  return {
    result: result.outcome,
    ...("reasonCodes" in result ? { reasonCodes: result.reasonCodes } : {}),
    ...("reason" in result ? { reason: result.reason } : {}),
    ...("sequenceOutcome" in result ? { sequenceOutcome: result.sequenceOutcome } : {}),
    ...("quality" in result ? { rejectedReasons: result.quality.rejectedReasons, score: result.quality.score } : {}),
    ...("lifecycle" in result ? { lifecycleOutcome: result.lifecycle.outcome } : {}),
    ...("error" in result ? { error: result.error } : {}),
  };
}

export async function runWatchlistScannerTick(options: WatchlistScannerOptions): Promise<string[]> {
  if (options.enforceMarketHours) {
    const session = getXtseSession(options.clock ?? systemClock);
    if (!session.isOpen) {
      console.log("[WatchlistScanner] Market is closed; skipping scan", {
        sessionDate: session.sessionDate,
        status: session.status,
        reason: session.reason,
      });
      return [];
    }
  }

  const symbols = await getScannerSymbols(options);

  for (const symbol of symbols) {
    const scannedAt = new Date();
    const startedAtMs = Date.now();

    try {
      if (options.autonomousPaperEngine) {
        const result = await runAutonomousChartSignalForSymbol({
          userId: options.userId,
          accountId: options.accountId,
          symbol,
          asOf: scannedAt,
        });
        console.debug("[WatchlistScanner] Autonomous chart-signal scan completed", {
          symbol,
          scannedAt: scannedAt.toISOString(),
          elapsedMs: Date.now() - startedAtMs,
          ...autonomousResultLogFields(result),
        });
      } else {
        const result = await runShadowAnalysisForSymbol({
          userId: options.userId,
          symbol,
        });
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
      }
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

  const session = getXtseSession(options.clock ?? systemClock);
  if (!session.isOpen) {
    console.log("[WatchlistScanner] Market is closed; stopping scanner", {
      sessionDate: session.sessionDate,
      status: session.status,
      reason: session.reason,
    });
    stopWatchlistScanner();
    return;
  }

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

  const session = getXtseSession(options.clock ?? systemClock);
  if (!session.isOpen) {
    console.log("[WatchlistScanner] Market is closed; scanner not started", {
      sessionDate: session.sessionDate,
      status: session.status,
      reason: session.reason,
    });
    return;
  }

  runningUserId = options.userId;
  const intervalMs = options.intervalMs ?? DEFAULT_SCAN_INTERVAL_MS;
  const symbolLimit = options.symbolLimit ?? DEFAULT_SYMBOL_LIMIT;

  console.log(`[WatchlistScanner] Starting for user ${options.userId}; polling watchlist symbols every ${intervalMs} ms`);

  const tickOptions: WatchlistScannerOptions = {
    userId: options.userId,
    accountId: options.accountId,
    symbolLimit,
    autonomousPaperEngine: options.autonomousPaperEngine,
    clock: options.clock,
  };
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
