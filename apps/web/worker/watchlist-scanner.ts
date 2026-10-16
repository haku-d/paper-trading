import { getProfileActivityScannerItems } from "@/lib/trading-engine/market-active-symbols";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import {
  executeCollectedAutonomousChartSignalEntry,
  persistAutonomousCandidateRanking,
  runAutonomousChartSignalForSymbol,
  type AutonomousChartSignalEntryCandidate,
} from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { rankMomentumSignals } from "@/lib/trading-engine/momentum-signal-ranking";
import { journalUniverseScanned } from "@/lib/trading-engine/journal";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import {
  getXtseSession,
  isXtsePreMarketPreparationWindow,
  systemClock,
  type Clock,
} from "@/lib/trading-engine/xtse-calendar";

const DEFAULT_SCAN_INTERVAL_MS = 60_000;
const DEFAULT_SYMBOL_LIMIT = 50;
const DEFAULT_AUTONOMOUS_SYMBOL_LIMIT = 10;
const MAX_AUTONOMOUS_CANDIDATES_PER_REFRESH = 30;
const AUTONOMOUS_UNIVERSE_REFRESH_MS = 5 * 60_000;
const AUTONOMOUS_UNIVERSE_RETRY_BASE_MS = 60_000;
const AUTONOMOUS_UNIVERSE_RETRY_MAX_MS = 15 * 60_000;

let interval: ReturnType<typeof setInterval> | null = null;
let runningUserId: string | null = null;
let tickInFlight = false;
const autonomousUniverseCache = new Map<string, { expiresAtMs: number; items: Awaited<ReturnType<typeof getProfileActivityScannerItems>> }>();
const autonomousUniverseFailures = new Map<string, { attempts: number; retryAtMs: number }>();
const scannerTicksInFlight = new Map<string, Promise<string[]>>();

export type WatchlistScannerOptions = {
  userId: string;
  /** Account context used for profile-aware autonomous market discovery. */
  accountId?: string | null;
  intervalMs?: number;
  symbolLimit?: number;
  autonomousPaperEngine?: boolean;
  clock?: Clock;
  enforceMarketHours?: boolean;
  /** Prepare the autonomous candidate universe before open without analyzing symbols. */
  prepareOnly?: boolean;
  /** Opt in to the 09:00-09:30 Toronto pre-market preparation window. */
  prepareWatchlistBeforeOpen?: boolean;
};

async function getScannerSymbols(options: WatchlistScannerOptions): Promise<string[]> {
  if (options.autonomousPaperEngine) {
    const symbolLimit = options.symbolLimit ?? DEFAULT_AUTONOMOUS_SYMBOL_LIMIT;
    const cacheKey = options.accountId ?? `user:${options.userId}`;
    const nowMs = (options.clock?.now() ?? new Date()).getTime();
    let cached = autonomousUniverseCache.get(cacheKey);

    if (!cached || cached.expiresAtMs <= nowMs) {
      const failure = autonomousUniverseFailures.get(cacheKey);
      if (failure && failure.retryAtMs > nowMs) {
        console.warn("[WatchlistScanner] Deferring universe refresh after provider failure", {
          accountId: options.accountId ?? null,
          retryAt: new Date(failure.retryAtMs).toISOString(),
          attempts: failure.attempts,
        });
        return [];
      }

      const scanAt = new Date(nowMs);
      const candidateLimit = Math.min(
        Math.max(symbolLimit * 3, 30),
        MAX_AUTONOMOUS_CANDIDATES_PER_REFRESH,
      );
      let items: Awaited<ReturnType<typeof getProfileActivityScannerItems>>;
      console.info("[WatchlistScanner] Refreshing autonomous universe within request budget", {
        accountId: options.accountId ?? null,
        candidateLimit,
        maxProviderOperations: 1 + candidateLimit * 3,
        refreshIntervalMs: AUTONOMOUS_UNIVERSE_REFRESH_MS,
      });
      try {
        items = await getProfileActivityScannerItems({
          userId: options.userId,
          accountId: options.accountId,
          limit: symbolLimit,
          candidateLimit,
        });
        cached = { expiresAtMs: nowMs + AUTONOMOUS_UNIVERSE_REFRESH_MS, items };
        autonomousUniverseCache.set(cacheKey, cached);
        autonomousUniverseFailures.delete(cacheKey);
      } catch (error) {
        const attempts = (failure?.attempts ?? 0) + 1;
        const retryDelayMs = Math.min(
          AUTONOMOUS_UNIVERSE_RETRY_BASE_MS * 2 ** (attempts - 1),
          AUTONOMOUS_UNIVERSE_RETRY_MAX_MS,
        );
        autonomousUniverseFailures.set(cacheKey, {
          attempts,
          retryAtMs: nowMs + retryDelayMs,
        });
        throw error;
      }

      if (options.accountId) {
        try {
          await journalUniverseScanned({
            userId: options.userId,
            accountId: options.accountId,
            sessionDate: getXtseSession(scanAt).sessionDate,
            symbols: cached.items.map((item) => item.symbol),
            rankings: cached.items.map((item) => ({ symbol: item.symbol, rank: item.rank, activityScore: item.activityScore })),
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

function autonomousResultLogFields(result: Awaited<ReturnType<typeof runAutonomousChartSignalForSymbol>>) {
  return {
    result: result.outcome,
    ...("reasonCodes" in result ? { reasonCodes: result.reasonCodes } : {}),
    ...("reason" in result ? { reason: result.reason } : {}),
    ...("sequenceOutcome" in result ? { sequenceOutcome: result.sequenceOutcome } : {}),
    ...("quality" in result ? { rejectedReasons: result.quality.rejectedReasons, score: result.quality.score } : {}),
    ...("lifecycle" in result ? { lifecycleOutcome: result.lifecycle.outcome } : {}),
    ...(result.outcome === "ENTRY_CANDIDATE" ? {
      signalId: result.signal.id,
      lane: result.ranking.lane,
      volumeSurge: result.ranking.volumeSurge,
      sessionGainPercent: result.ranking.sessionGainPercent,
    } : {}),
    ...( "error" in result ? { error: result.error } : {}),
  };
}

async function runWatchlistScannerTickInternal(options: WatchlistScannerOptions): Promise<string[]> {
  const clock = options.clock ?? systemClock;
  const needsSession = Boolean(
    options.enforceMarketHours || options.prepareOnly || options.prepareWatchlistBeforeOpen,
  );
  const now = needsSession ? clock.now() : null;
  const session = now ? getXtseSession(now) : null;
  const preparingBeforeOpen = Boolean(
    options.prepareWatchlistBeforeOpen && now
      && isXtsePreMarketPreparationWindow({ now: () => now }),
  );
  if (options.prepareOnly && !preparingBeforeOpen) return [];
  if (options.enforceMarketHours && !session?.isOpen && !preparingBeforeOpen) {
    console.log("[WatchlistScanner] Market is closed; skipping scan", {
      sessionDate: session?.sessionDate,
      status: session?.status,
      reason: session?.reason,
    });
    return [];
  }

  const symbols = await getScannerSymbols(options);
  if (options.prepareOnly || preparingBeforeOpen) {
    console.log("[WatchlistScanner] Prepared autonomous candidate universe before open", {
      sessionDate: session?.sessionDate,
      count: symbols.length,
    });
    return symbols;
  }

  const entryCandidates: AutonomousChartSignalEntryCandidate[] = [];
  let exitCreated = false;
  let collectionIncomplete = false;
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
          deferEntryExecution: true,
        });
        if (result.outcome === "ENTRY_CANDIDATE") {
          entryCandidates.push(result);
        }
        if (result.outcome === "EXIT_CREATED") exitCreated = true;
        if (result.outcome === "ERROR" || (result.outcome === "NO_SIGNAL" && result.reason === "PROVIDER_ERROR")) {
          collectionIncomplete = true;
        }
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
      if (options.autonomousPaperEngine) collectionIncomplete = true;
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

  if (options.autonomousPaperEngine && entryCandidates.length > 0 && !exitCreated && !collectionIncomplete) {
    const ranked = rankMomentumSignals(entryCandidates.map((candidate) => ({
      candidate,
      symbol: candidate.symbol,
      signalId: candidate.signal.id,
      signalTime: candidate.signal.time,
      ...candidate.ranking,
    })));
    const winner = ranked[0].candidate;
    for (const [index, rankedCandidate] of ranked.entries()) {
      await persistAutonomousCandidateRanking({
        candidate: rankedCandidate.candidate,
        rank: index + 1,
        candidateCount: ranked.length,
        selected: rankedCandidate.candidate === winner,
      });
    }
    const result = await executeCollectedAutonomousChartSignalEntry(winner);
    console.info("[WatchlistScanner] Ranked autonomous entry candidate selected", {
      symbol: winner.symbol,
      signalId: winner.signal.id,
      lane: winner.ranking.lane,
      volumeSurge: winner.ranking.volumeSurge,
      sessionGainPercent: winner.ranking.sessionGainPercent,
      candidateCount: entryCandidates.length,
      executionOutcome: result.outcome,
    });
  }

  return symbols;
}

export function runWatchlistScannerTick(options: WatchlistScannerOptions): Promise<string[]> {
  const key = options.accountId ?? `user:${options.userId}`;
  const inFlight = scannerTicksInFlight.get(key);
  if (inFlight) return inFlight;

  const tick = runWatchlistScannerTickInternal(options).finally(() => {
    if (scannerTicksInFlight.get(key) === tick) scannerTicksInFlight.delete(key);
  });
  scannerTicksInFlight.set(key, tick);
  return tick;
}

function scheduleScannerTick(options: WatchlistScannerOptions): void {
  if (tickInFlight) return;

  const clock = options.clock ?? systemClock;
  const now = clock.now();
  const session = getXtseSession(now);
  const preparingBeforeOpen = Boolean(
    options.prepareWatchlistBeforeOpen && isXtsePreMarketPreparationWindow({ now: () => now }),
  );
  if (!session.isOpen && !preparingBeforeOpen) {
    console.log("[WatchlistScanner] Market is closed; stopping scanner", {
      sessionDate: session.sessionDate,
      status: session.status,
      reason: session.reason,
    });
    stopWatchlistScanner();
    return;
  }

  tickInFlight = true;
  runWatchlistScannerTick({
    ...options,
    prepareOnly: !session.isOpen && preparingBeforeOpen,
  })
    .catch((error) => {
      console.error("[WatchlistScanner] Poll error:", error);
    })
    .finally(() => {
      tickInFlight = false;
    });
}

export function startWatchlistScanner(options: WatchlistScannerOptions): void {
  if (interval) return;

  const clock = options.clock ?? systemClock;
  const now = clock.now();
  const session = getXtseSession(now);
  const preparingBeforeOpen = Boolean(
    options.prepareWatchlistBeforeOpen && isXtsePreMarketPreparationWindow({ now: () => now }),
  );
  if (!session.isOpen && !preparingBeforeOpen) {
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
    prepareWatchlistBeforeOpen: options.prepareWatchlistBeforeOpen,
    clock: options.clock,
  };
  scheduleScannerTick(tickOptions);

  interval = setInterval(() => {
    scheduleScannerTick(tickOptions);
  }, intervalMs);

  if (interval.unref) interval.unref();
}

export function stopWatchlistScanner(): void {
  autonomousUniverseCache.clear();
  autonomousUniverseFailures.clear();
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
