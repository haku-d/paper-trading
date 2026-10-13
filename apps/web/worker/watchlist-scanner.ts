import { getProfileActivityScannerItems } from "@/lib/trading-engine/market-active-symbols";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runAutonomousChartSignalForSymbol } from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { runAutonomousChartSignalDispatcher, type DispatcherOptions, type DispatcherSymbolResult } from "@/lib/trading-engine/v2-dispatcher";
import { getOrCreateActiveTradingProfile } from "@/lib/trading-engine/trading-profile-repository";
import { journalUniverseScanned } from "@/lib/trading-engine/journal";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { getXtseSession, systemClock, type Clock } from "@/lib/trading-engine/xtse-calendar";

const DEFAULT_SCAN_INTERVAL_MS = 60_000;
const DEFAULT_SYMBOL_LIMIT = 50;
const DEFAULT_AUTONOMOUS_SYMBOL_LIMIT = 10;
const AUTONOMOUS_UNIVERSE_REFRESH_MS = 5 * 60_000;

let interval: ReturnType<typeof setInterval> | null = null;
let runningUserId: string | null = null;
let tickInFlight = false;
const autonomousUniverseCache = new Map<string, { expiresAtMs: number; items: Awaited<ReturnType<typeof getProfileActivityScannerItems>> }>();

export type WatchlistScannerOptions = {
  userId: string;
  /** Account context used for profile-aware autonomous market discovery. */
  accountId?: string | null;
  intervalMs?: number;
  symbolLimit?: number;
  autonomousPaperEngine?: boolean;
  /**
   * Omitted or true routes through the dispatcher; the global feature flag
   * and active profile schema select v1 or v2. This never forces v2.
   * Explicit false preserves the direct v1 runner compatibility override.
   */
  useV2Strategy?: boolean;
  clock?: Clock;
  enforceMarketHours?: boolean;
};

async function getScannerSymbols(options: WatchlistScannerOptions): Promise<string[]> {
  if (options.autonomousPaperEngine) {
    const symbolLimit = options.symbolLimit ?? DEFAULT_AUTONOMOUS_SYMBOL_LIMIT;
    const cacheKey = options.accountId ?? `user:${options.userId}`;
    const nowMs = (options.clock?.now() ?? new Date()).getTime();
    let cached = autonomousUniverseCache.get(cacheKey);

    if (!cached || cached.expiresAtMs <= nowMs) {
      const scanAt = options.clock?.now() ?? new Date();
      const items = await getProfileActivityScannerItems({
        userId: options.userId,
        accountId: options.accountId,
        limit: symbolLimit,
        candidateLimit: Math.max(symbolLimit * 3, 30),
      });
      cached = { expiresAtMs: nowMs + AUTONOMOUS_UNIVERSE_REFRESH_MS, items };
      autonomousUniverseCache.set(cacheKey, cached);

      if (options.accountId) {
        try {
          await journalUniverseScanned({
            userId: options.userId,
            accountId: options.accountId,
            sessionDate: getXtseSession(scanAt).sessionDate,
            symbols: items.map((item) => item.symbol),
            rankings: items.map((item) => ({ symbol: item.symbol, rank: item.rank, activityScore: item.activityScore })),
            occurredAt: scanAt,
          });
        } catch (error) {
          console.error("[WatchlistScanner] Failed to journal autonomous universe", {
            userId: options.userId,
            accountId: options.accountId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    const symbols = cached.items.map((item) => item.symbol);
    console.debug("[WatchlistScanner] Selected autonomous market candidates", {
      source: "profile_activity",
      userId: options.userId,
      accountId: options.accountId ?? null,
      count: symbols.length,
      symbols,
      rankings: cached.items.map((item) => ({
        symbol: item.symbol,
        rank: item.rank,
        activityScore: item.activityScore,
      })),
    });
    return symbols;
  }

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

function autonomousResultLogFields(result: DispatcherSymbolResult) {
  return {
    result: result.outcome,
    ...("reasonCodes" in result ? { reasonCodes: result.reasonCodes } : {}),
    ...("reason" in result ? { reason: result.reason } : {}),
    ...("sequenceOutcome" in result ? { sequenceOutcome: result.sequenceOutcome } : {}),
    ...("quality" in result ? { rejectedReasons: result.quality.rejectedReasons, score: result.quality.score } : {}),
    ...("lifecycle" in result && result.lifecycle ? { lifecycleOutcome: result.lifecycle.outcome } : {}),
    ...("error" in result ? { error: result.error } : {}),
  };
}

export type AutonomousScannerExecutor = (options: DispatcherOptions) => Promise<DispatcherSymbolResult>;

export async function runWatchlistScannerTick(
  options: WatchlistScannerOptions,
  autonomousExecutor: AutonomousScannerExecutor = runAutonomousChartSignalDispatcher,
): Promise<string[]> {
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
  // Pin only the default dispatcher sweep; custom executors own their profile context.
  const runtimeProfile = options.autonomousPaperEngine && options.accountId && symbols.length
    && options.useV2Strategy !== false && autonomousExecutor === runAutonomousChartSignalDispatcher
    ? await getOrCreateActiveTradingProfile({ userId: options.userId, accountId: options.accountId })
    : undefined;

  for (const symbol of symbols) {
    const scannedAt = (options.clock ?? systemClock).now();
    const startedAtMs = Date.now();

    try {
      if (options.autonomousPaperEngine) {
        // Use the dispatcher: it selects v1 or v2 based on the active profile's
        // schemaVersion and the STRATEGY_V2_ENABLED flag. When the flag is off
        // (the default) or the profile is v1, the dispatcher delegates to the
        // existing v1 runner — behavior is identical to the prior implementation.
        const result = options.useV2Strategy !== false
          ? await autonomousExecutor({
              userId: options.userId,
              accountId: options.accountId,
              symbol,
              asOf: scannedAt,
              ...(runtimeProfile ? { runtimeProfile } : {}),
            })
          : await runAutonomousChartSignalForSymbol({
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
  const symbolLimit = options.symbolLimit ?? (options.autonomousPaperEngine ? DEFAULT_AUTONOMOUS_SYMBOL_LIMIT : DEFAULT_SYMBOL_LIMIT);
  const source = options.autonomousPaperEngine ? "ranked market candidates" : "watchlist symbols";

  console.log(`[WatchlistScanner] Starting for user ${options.userId}; polling ${source} every ${intervalMs} ms`);

  const tickOptions: WatchlistScannerOptions = {
    userId: options.userId,
    accountId: options.accountId,
    symbolLimit,
    autonomousPaperEngine: options.autonomousPaperEngine,
    useV2Strategy: options.useV2Strategy,
    clock: options.clock,
    enforceMarketHours: options.enforceMarketHours,
  };
  scheduleScannerTick(tickOptions);

  interval = setInterval(() => {
    scheduleScannerTick(tickOptions);
  }, intervalMs);

  if (interval.unref) interval.unref();
}

export function stopWatchlistScanner(): void {
  autonomousUniverseCache.clear();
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
