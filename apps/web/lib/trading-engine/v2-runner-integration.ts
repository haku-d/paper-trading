/**
 * V2 Runner Integration — bridges the v2 strategy modules (Phases 2–11)
 * with the existing autonomous trading runner (Phase 9 integration).
 *
 * Provides `runV2AutonomousChartSignalForSymbol`, a sibling to
 * `runAutonomousChartSignalForSymbol` that uses the v2 pipeline:
 *   - v2 profile resolution
 *   - v2 market regime classifier
 *   - v2 momentum score
 *   - v2 gap classifier
 *   - v2 corp-action gate
 *   - v2 consecutive-loss lock
 *   - v2 trade plan fields
 *   - v2 bar state machine (executed by the observation window after fill)
 *
 * Strategy selection is automatic: if the active profile's `schemaVersion`
 * is `trading-profile.v2`, the v2 path runs; otherwise the v1 path runs.
 * `STRATEGY_V2_ENABLED` (Phase 1) acts as a hard override.
 *
 * The existing v1 runner is NOT modified. The dispatcher
 * `runAutonomousChartSignalForSymbolDispatcher` (in the same file's
 * re-export section) is the recommended entry point.
 */
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { STRATEGY_V2_ID, STRATEGY_CONTRACT_VERSION } from "./pipeline-contracts";
import { TRADING_PROFILE_V2_SCHEMA_VERSION } from "./trading-profile";
import {
  computeMomentumScore,
  type MomentumScore,
  type MomentumScoreInput,
} from "./momentum-score";
import {
  buildMarketRegimeInputFromBars,
  classifyMarketRegime,
  evaluateRegimeGate,
  type MarketRegimeDecision,
} from "./market-regime";
import { classifyGap, evaluateElevatedScoreGate, type GapDecision } from "./gap-classifier";
import { evaluateCorpActionGate, type CorpActionEvent } from "./corp-action-gate";
import { monitorAccountConsecutiveLosses } from "./consecutive-loss-monitor";
import {
  TradingProfileSnapshotV2Schema,
  STRATEGY_V2_ENABLED,
  type TradingProfileSnapshotV2,
} from "./trading-profile";
import { decideV2Entry, runV2AutonomousChartSignal, V2_RUNNER_REJECTION_REASONS, type V2RunnerServiceResult } from "./v2-runner";
import { buildV2ScoreInput } from "./v2-chart-features";
import { detectTradeCandidateSignals, type TradeCandidateSignal } from "./trade-candidate-markers";
import {
  deriveChartSignalPrices,
  executeAutonomousPaperEntryFromChartSignal,
  executeAutonomousPaperExitFromChartSignal,
  type AutonomousPaperLifecycleResult,
} from "./autonomous-paper-engine";
import { classifyChartEntrySequence, selectChartEntrySignal, type ChartEntrySequenceState } from "./chart-signal-entry";
import { getCompletedAutonomousEntryBars, loadAutonomousChartSignalSequenceState } from "./autonomous-chart-signal-runner";
import { evaluateChartSignalQuality } from "./chart-signal-entry";
import { recordRejectedTrigger } from "./rejected-trigger-journal";
import { recordEngineJournalEntry, type EngineJournalEventType } from "./journal";
import { getXtseSession, type XtseSession } from "./xtse-calendar";
import { getOrCreateActiveTradingProfile, type TradingProfileRecord } from "./trading-profile-repository";
import { CHART_QUOTE_FUTURE_TOLERANCE_MS, areChartBarsValid } from "./chart-market-snapshot";
import { CHART_ATR_MIN_BARS } from "./chart-entry-volatility";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Inputs to the v2 runner. Mirrors `RunAutonomousChartSignalForSymbolOptions`. */
export type RunV2AutonomousChartSignalForSymbolOptions = {
  userId: string;
  accountId: string;
  symbol: string;
  asOf?: Date;
  sessionId?: string;
  sequenceState?: ChartEntrySequenceState;
  enforceMarketOpen?: boolean;
  runtimeProfile?: TradingProfileRecord;
};

/** Result of the v2 runner. Mirrors the v1 result discriminated union. */
export type V2RunnerSymbolResult =
  | { outcome: "EXIT_CREATED"; symbol: string; signal: TradeCandidateSignal; lifecycle: AutonomousPaperLifecycleResult }
  | { outcome: "ENTRY_CREATED"; symbol: string; signal: TradeCandidateSignal; lifecycle: AutonomousPaperLifecycleResult }
  | { outcome: "NO_SIGNAL"; symbol: string; reason: string; signals?: TradeCandidateSignal[] }
  | { outcome: "SEQUENCE_IGNORED"; symbol: string; signal: TradeCandidateSignal; sequenceOutcome: string; reason: string }
  | { outcome: "QUALITY_REJECTED"; symbol: string; signal: TradeCandidateSignal; reasons: ReadonlyArray<string> }
  | { outcome: "BLOCKED"; symbol: string; reasonCodes: ReadonlyArray<string>; signal?: TradeCandidateSignal; lifecycle?: AutonomousPaperLifecycleResult }
  | { outcome: "ERROR"; symbol: string; error: string };

// ─────────────────────────────────────────────────────────────────────────────
//  Strategy selection
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Determine whether the v2 strategy should run for the given account.
 *
 * Returns true if:
 *   - `STRATEGY_V2_ENABLED` is true (global override), AND
 *   - the active profile's `schemaVersion` is `trading-profile.v2`.
 *
 * Returns false otherwise (v1 path is used).
 */
export async function shouldUseV2Strategy(input: {
  userId: string;
  accountId: string;
}): Promise<boolean> {
  if (!STRATEGY_V2_ENABLED) return false;
  const profile = await getOrCreateActiveTradingProfile({
    userId: input.userId,
    accountId: input.accountId,
  });
  return profile.snapshot.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION;
}

/**
 * Resolve the v2 profile for an account. Returns null for a non-v2 profile;
 * malformed v2 snapshots throw rather than filling required settings from defaults.
 */
export async function resolveV2ProfileForAccount(input: {
  userId: string;
  accountId: string;
}): Promise<TradingProfileSnapshotV2 | null> {
  const profile = await getOrCreateActiveTradingProfile({
    userId: input.userId,
    accountId: input.accountId,
  });
  if (profile.snapshot.schemaVersion !== TRADING_PROFILE_V2_SCHEMA_VERSION) {
    return null;
  }
  return TradingProfileSnapshotV2Schema.parse(profile.snapshot);
}

// ─────────────────────────────────────────────────────────────────────────────
//  Main entry point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * V2 strategy runner. Mirrors the v1 `runAutonomousChartSignalForSymbol`
 * structure but uses the v2 pipeline. Returns a discriminated union
 * describing the outcome.
 */
export async function runV2AutonomousChartSignalForSymbol(
  options: RunV2AutonomousChartSignalForSymbolOptions,
): Promise<V2RunnerSymbolResult> {
  const symbol = options.symbol.trim().toUpperCase();
  const asOf = options.asOf ?? new Date();
  const session = getXtseSession(asOf);

  if (!options.accountId) {
    return { outcome: "BLOCKED", symbol, reasonCodes: ["ACCOUNT_REQUIRED"] };
  }

  try {
    // 1. Resolve the v2 profile.
    const runtimeProfile = options.runtimeProfile?.snapshot;
    if (options.runtimeProfile && (
      options.runtimeProfile.profile.userId !== options.userId ||
      options.runtimeProfile.profile.accountId !== options.accountId ||
      options.runtimeProfile.profile.id !== runtimeProfile?.profileId ||
      options.runtimeProfile.version.id !== runtimeProfile.profileVersionId ||
      options.runtimeProfile.version.profileId !== runtimeProfile.profileId
    )) return { outcome: "BLOCKED", symbol, reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"] };
    const account = await prisma.account.findFirst({
      where: { id: options.accountId, userId: options.userId, mode: "SANDBOX" }, select: { id: true },
    });
    if (!account) return { outcome: "BLOCKED", symbol, reasonCodes: ["ACCOUNT_UNSUPPORTED_OR_MISSING"] };

    // Exit detection does not depend on an entry-compatible profile or flag.
    if ((options.enforceMarketOpen ?? true) && !session.isOpen) {
      return { outcome: "NO_SIGNAL", symbol, reason: "MARKET_CLOSED" };
    }

    const dataResult = await loadV2ChartSignalData(symbol, asOf, session);
    if (dataResult.outcome === "SKIPPED") {
      return { outcome: "NO_SIGNAL", symbol, reason: dataResult.reason };
    }

    // 3. Detect trade-candidate signals and select.
    const signals = detectTradeCandidateSignals(dataResult.bars, { activeLastBar: false });
    const latestBar = dataResult.bars.at(-1);
    const exitSignal = [...signals].filter((candidate) =>
      candidate.direction === "out" && candidate.strength !== "watch" && latestBar &&
      (candidate.time === latestBar.time || candidate.barIndex === dataResult.bars.length - 1)
    ).sort((left, right) => right.time - left.time || right.confidence - left.confidence)[0];
    if (exitSignal) {
      const sequence = options.sequenceState ?? await loadAutonomousChartSignalSequenceState({ accountId: options.accountId, symbol });
      if (sequence.hasOpenTrade || sequence.hasOpenPosition) {
        const lifecycle = await executeAutonomousPaperExitFromChartSignal({
          userId: options.userId, accountId: options.accountId, symbol, signal: exitSignal, asOf,
        });
        if (lifecycle.outcome === "EXIT_CREATED") return { outcome: "EXIT_CREATED", symbol, signal: exitSignal, lifecycle };
        if (lifecycle.outcome === "BLOCKED") return { outcome: "BLOCKED", symbol, signal: exitSignal, reasonCodes: lifecycle.reasonCodes };
        return { outcome: "ERROR", symbol, error: `Unsupported exit lifecycle outcome: ${lifecycle.outcome}` };
      }
    }

    if (!STRATEGY_V2_ENABLED) return { outcome: "BLOCKED", symbol, reasonCodes: ["V2_ENTRIES_DISABLED"] };
    if (runtimeProfile) {
      const [version, owner] = await Promise.all([
        prisma.tradingProfileVersion.findFirst({ where: { id: runtimeProfile.profileVersionId, profileId: runtimeProfile.profileId }, select: { id: true } }),
        prisma.tradingProfile.findFirst({ where: { id: runtimeProfile.profileId, userId: options.userId, accountId: options.accountId }, select: { id: true } }),
      ]);
      if (!version || !owner) return { outcome: "BLOCKED", symbol, reasonCodes: ["PROFILE_ACCOUNT_MISMATCH_OR_STALE"] };
    }
    const profile = runtimeProfile
      ? runtimeProfile.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION ? TradingProfileSnapshotV2Schema.parse(runtimeProfile) : null
      : await resolveV2ProfileForAccount({ userId: options.userId, accountId: options.accountId });
    if (!profile) return { outcome: "BLOCKED", symbol, reasonCodes: ["V2_PROFILE_NOT_FOUND"] };
    if (dataResult.bars.length < CHART_ATR_MIN_BARS) return { outcome: "NO_SIGNAL", symbol, reason: "INSUFFICIENT_BARS" };

    const selection = selectChartEntrySignal(signals, dataResult.bars);
    if (selection.action === "SKIPPED") {
      return { outcome: "NO_SIGNAL", symbol, reason: selection.reason, signals };
    }
    const signal = selection.signal;

    // 4. Sequence check (same as v1 — uses existing logic).
    const sequenceState = options.sequenceState as Parameters<typeof classifyChartEntrySequence>[1] | undefined;
    if (sequenceState) {
      const sequence = classifyChartEntrySequence(signal, sequenceState);
      if (sequence.outcome !== "ENTER") {
        return {
          outcome: "SEQUENCE_IGNORED",
          symbol,
          signal,
          sequenceOutcome: sequence.outcome,
          reason: sequence.reason,
        };
      }
    }

    // 5. Compute v2 features in parallel.
    const [
      scoreInput,
      regimeInput,
      corpActionEvents,
      todayOpen,
      priorClose,
    ] = await Promise.all([
      buildV2ScoreInput(signal, dataResult.bars, dataResult.quote),
      loadV2RegimeInput(asOf),
      loadCorpActionEvents(symbol, asOf),
      loadTodayOpen(symbol, asOf),
      loadPriorClose(symbol, asOf),
    ]);

    const regime: MarketRegimeDecision = classifyMarketRegime(regimeInput);
    const gap: GapDecision = classifyGap({ todayOpen, priorClose });

    // 6. Pre-trade lock check (consecutive-loss; daily-loss is already
    //    handled by executeAutonomousPaperEntryFromChartSignal).
    const consecLoss = await monitorAccountConsecutiveLosses({
      accountId: options.accountId,
      now: asOf,
    });
    if (consecLoss.outcome === "HALTED") {
      await recordRejectionWithV2({
        accountId: options.accountId,
        symbol,
        setup: mapSetupId(signal.id),
        triggerTime: new Date(signal.time * 1000),
        barTime: new Date(signal.time * 1000),
        profileVersionId: profile.profileVersionId,
        reasonCode: V2_RUNNER_REJECTION_REASONS.CONSECUTIVE_LOSS_HALTED,
        reason: `Consecutive-loss lock active (${consecLoss.consecutiveLosses} losses)`,
      });
      return {
        outcome: "BLOCKED",
        symbol,
        signal,
        reasonCodes: [V2_RUNNER_REJECTION_REASONS.CONSECUTIVE_LOSS_HALTED],
      };
    }

    // 7. Run the pure v2 decision.
    const decision = decideV2Entry({
      accountId: options.accountId,
      symbol,
      asOf,
      profile,
      scoreInput,
      regime,
      todayOpen,
      priorClose,
      corpActionEvents,
      killSwitchActive: false,
      recordRejection: true,
      setup: mapSetupId(signal.id),
      barTime: new Date(signal.time * 1000),
      planInput: {} as never,  // service function builds the plan directly
    });

    if (decision.outcome === "REJECTED") {
      await recordRejectionWithV2({
        accountId: options.accountId,
        symbol,
        setup: mapSetupId(signal.id),
        triggerTime: new Date(signal.time * 1000),
        barTime: new Date(signal.time * 1000),
        profileVersionId: profile.profileVersionId,
        reasonCode: decision.reasonCode,
        reason: decision.reasons[0] ?? decision.reasonCode,
        score: computeMomentumScore(scoreInput).total,
        evidence: buildScoreRejectionEvidence(scoreInput, profile, regime),
      });
      return {
        outcome: "BLOCKED",
        symbol,
        signal,
        reasonCodes: [decision.reasonCode],
      };
    }

    // Quantize one structural bracket before quality and sizing. Execution must
    // consume these prices unchanged rather than derive a second bracket.
    const prices = deriveChartSignalPrices({ signal, quote: dataResult.quote, bars: dataResult.bars, profile });
    if (!prices) {
      await recordRejectionWithV2({
        accountId: options.accountId, symbol, profileVersionId: profile.profileVersionId,
        setup: mapSetupId(signal.id), triggerTime: new Date(signal.time * 1000), barTime: new Date(signal.time * 1000),
        reasonCode: "PLAN_INPUT_UNAVAILABLE", reason: "Required structural bracket inputs unavailable",
      });
      return { outcome: "BLOCKED", symbol, signal, reasonCodes: ["PLAN_INPUT_UNAVAILABLE"] };
    }
    const quality = evaluateChartSignalQuality({
      executionContext: "PAPER",
      signal,
      quote: dataResult.quote,
      bars: dataResult.bars,
      dailyBars: dataResult.dailyBars,
      ...prices,
      asOf,
      profile,
      minBars: CHART_ATR_MIN_BARS,
      entryInterval: "5m",
    });
    if (!quality.passed) {
      const evidence: Record<string, number | string | boolean | null> = {
        ...prices,
        barCount: dataResult.bars.length,
        ...buildScoreRejectionEvidence(scoreInput, profile, regime),
      };
      for (const factor of quality.factors) {
        if (!factor.evidence) continue;
        for (const [key, value] of Object.entries(factor.evidence)) {
          if (value === null || ["number", "string", "boolean"].includes(typeof value)) {
            evidence[`${factor.name}.${key}`] = value as number | string | boolean | null;
          }
        }
      }
      await recordRejectionWithV2({
        accountId: options.accountId,
        profileVersionId: profile.profileVersionId,
        symbol,
        setup: mapSetupId(signal.id),
        triggerTime: new Date(signal.time * 1000),
        barTime: new Date(signal.time * 1000),
        reasonCode: quality.rejectedReasons[0] ?? "QUALITY_REJECTED",
        reasonCodes: quality.rejectedReasons,
        reason: "Chart signal quality gates failed",
        score: decision.score.total,
        evidence,
      });
      return {
        outcome: "QUALITY_REJECTED",
        symbol,
        signal,
        reasons: quality.rejectedReasons,
      };
    }

    // Persist the actual classified context with the same bracket.
    const lifecycle = await executeAutonomousPaperEntryFromChartSignal({
      userId: options.userId,
      accountId: options.accountId,
      symbol,
      analysisId: `chart-signal:${symbol}:${signal.time}`,
      signal,
      quality,
      quote: dataResult.quote,
      bars: dataResult.bars,
      dailyBars: dataResult.dailyBars,
      tradingProfile: profile,
      prices,
      planMetadata: {
        regime: { contractVersion: STRATEGY_CONTRACT_VERSION, proxySymbol: "XIU.TO", asOf: asOf.toISOString(), regime: regime.regime, score: regime.score },
        gapBand: gap.band,
        exitModel: "FIXED_2R",
      },
      asOf,
      sessionId: options.sessionId,
      enabled: true,
    });

    if (!lifecycle) return { outcome: "BLOCKED", symbol, signal, reasonCodes: ["ENTRY_PRECONDITIONS_REJECTED"] };
    if (lifecycle.outcome === "ENTRY_CREATED") {
      // Journal the v2 plan event with regime, gap, score, regime decision.
      try {
        await recordEngineJournalEntry({
          userId: options.userId,
          accountId: options.accountId,
          idempotencyKey: `v2-trend-planned:${symbol}:${signal.time}:${profile.profileVersionId}`,
          eventType: "TRADE_PLANNED" as EngineJournalEventType,
          occurredAt: asOf,
          profileVersionId: profile.profileVersionId,
          strategyVersionId: STRATEGY_V2_ID,
          symbol,
          reasonCodes: [decision.regime.regime, gap.band],
          payload: {
            strategyVersion: STRATEGY_V2_ID,
            score: decision.score.total,
            scoreBand: decision.score.band,
            regime: decision.regime.regime,
            regimeScore: decision.regime.score,
            gapBand: gap.band,
            gapPct: gap.gapPct,
            setup: mapSetupId(signal.id),
          },
        });
      } catch (error) {
        console.error("V2 entry audit persistence failed after order creation", {
          accountId: options.accountId, symbol, profileVersionId: profile.profileVersionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return { outcome: "ENTRY_CREATED", symbol, signal, lifecycle };
    }

    if (lifecycle.outcome === "BLOCKED" || lifecycle.outcome === "RISK_REJECTED" || lifecycle.outcome === "PLANNING_REJECTED") {
      return {
        outcome: "BLOCKED",
        symbol,
        signal,
        reasonCodes: [lifecycle.outcome, ...(lifecycle.outcome === "RISK_REJECTED" ? lifecycle.decision.reasonCodes : lifecycle.reasonCodes)],
        lifecycle,
      };
    }

    return { outcome: "ERROR", symbol, error: `Unsupported lifecycle outcome: ${String((lifecycle as { outcome: string }).outcome)}` };
  } catch (error) {
    return { outcome: "ERROR", symbol, error: error instanceof Error ? error.message : String(error) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Data loaders
// ─────────────────────────────────────────────────────────────────────────────

type V2ChartDataResult =
  | { outcome: "LOADED"; quote: Quote; bars: Bar[]; dailyBars: Bar[] }
  | { outcome: "SKIPPED"; reason: string };

async function loadV2ChartSignalData(
  symbol: string,
  asOf: Date,
  session: XtseSession,
): Promise<V2ChartDataResult> {
  if (!session.isOpen) {
    return { outcome: "SKIPPED", reason: "MARKET_CLOSED" };
  }
  try {
    const [quote, barsResult, dailyBarsResult] = await Promise.all([
      marketDataService.getQuote(symbol),
      marketDataService.getBars(symbol, "5m", "1d"),
      marketDataService.getBars(symbol, "1d", "3mo").catch(() => ({ bars: [] })),
    ]);
    if (
      !areChartBarsValid(barsResult.bars) ||
      barsResult.bars.some((bar) => bar.time * 1000 > asOf.getTime() + CHART_QUOTE_FUTURE_TOLERANCE_MS)
    ) {
      return { outcome: "SKIPPED", reason: "BARS_INVALID" };
    }

    return {
      outcome: "LOADED",
      quote,
      bars: getCompletedAutonomousEntryBars(barsResult.bars, asOf, session, "5m"),
      dailyBars: dailyBarsResult.bars,
    };
  } catch (error) {
    return {
      outcome: "SKIPPED",
      reason: `PROVIDER_ERROR:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function loadV2RegimeInput(asOf: Date): Promise<ReturnType<typeof buildMarketRegimeInputFromBars>> {
  // Default proxy: XIU.TO (per R-25).
  const PROXY_SYMBOL = "XIU.TO";
  try {
    const proxyBars = await marketDataService.getBars(PROXY_SYMBOL, "5m", "1d");
    if (proxyBars.bars.length === 0) {
      // Fallback: return a synthetic NEUTRAL input.
      return {
        bars: [],
        vwap: null,
        emaShort: 0,
        emaLong: 0,
        openingRangeLow: null,
        openingRangeHigh: null,
        sessionOpenPrice: 0,
        currentPrice: 0,
      };
    }
    return buildMarketRegimeInputFromBars({
      bars: proxyBars.bars,
    });
  } catch {
    return {
      bars: [],
      vwap: null,
      emaShort: 0,
      emaLong: 0,
      openingRangeLow: null,
      openingRangeHigh: null,
      sessionOpenPrice: 0,
      currentPrice: 0,
    };
  }
}

async function loadCorpActionEvents(symbol: string, asOf: Date): Promise<CorpActionEvent[]> {
  // The corp-action-gate is a Phase 9 stub: the corporateActionEvent
  // table doesn't exist yet. Until it does, return an empty list.
  // When the table is added, query it here.
  return [];
}

async function loadTodayOpen(symbol: string, asOf: Date): Promise<number> {
  try {
    const dailyBars = await marketDataService.getBars(symbol, "1d", "5d");
    if (dailyBars.bars.length === 0) return 0;
    const today = new Date(asOf);
    today.setHours(0, 0, 0, 0);
    const todayBar = dailyBars.bars.find((b) => new Date(b.time * 1000) >= today);
    return todayBar?.open ?? 0;
  } catch {
    return 0;
  }
}

async function loadPriorClose(symbol: string, asOf: Date): Promise<number> {
  try {
    const dailyBars = await marketDataService.getBars(symbol, "1d", "5d");
    if (dailyBars.bars.length < 2) return 0;
    const today = new Date(asOf);
    today.setHours(0, 0, 0, 0);
    const todayBar = dailyBars.bars.find((b) => new Date(b.time * 1000) >= today);
    if (!todayBar) return 0;
    const priorBar = dailyBars.bars[dailyBars.bars.indexOf(todayBar) - 1];
    return priorBar?.close ?? 0;
  } catch {
    return 0;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

function mapSetupId(signalId: string): string {
  // Map chart-signal IDs to v2 setup IDs.
  if (signalId.includes("breakout") && signalId.includes("retest")) return "BREAKOUT_RETEST";
  if (signalId.includes("vwap_reclaim")) return "VWAP_RECLAIM";
  if (signalId.includes("pullback")) return "TREND_PULLBACK";
  if (signalId.includes("range_break") || signalId.includes("compression")) return "RANGE_BREAK";
  if (signalId.includes("breakout")) return "BREAKOUT";
  return "BREAKOUT";
}

function buildScoreRejectionEvidence(
  scoreInput: MomentumScoreInput,
  profile: TradingProfileSnapshotV2,
  regime: MarketRegimeDecision,
): Record<string, number | string | boolean | null> {
  const score = computeMomentumScore(scoreInput);
  const evidence: Record<string, number | string | boolean | null> = {
    scorerAtrInput: scoreInput.atrPct,
    rvol: scoreInput.rvol,
    score: score.total,
    scoreBand: score.band,
    scoreIneligible: score.ineligible,
    scoreIneligibleReason: score.ineligibleReason,
    regime: regime.regime,
    regimeScore: regime.score,
    minScoreSupportive: profile.quality.minScoreSupportive,
    minScoreNeutral: profile.quality.minScoreNeutral,
  };
  // Retain the scorer's actual input without relabeling its currently conflicting ATR units.
  for (const factor of score.factors) {
    evidence[`score.${factor.name}`] = factor.score;
    for (const [key, value] of Object.entries(factor.evidence)) {
      evidence[`score.${factor.name}.${key}`] = value;
    }
  }
  return evidence;
}

async function recordRejectionWithV2(input: {
  accountId: string;
  profileVersionId: string;
  symbol: string;
  setup: string;
  triggerTime: Date;
  barTime: Date;
  reasonCode: string;
  reason: string;
  score?: number;
  reasonCodes?: ReadonlyArray<string>;
  evidence?: Readonly<Record<string, number | string | boolean | null>>;
}): Promise<void> {
  try {
    await recordRejectedTrigger({
      accountId: input.accountId,
      strategyVersionId: STRATEGY_V2_ID,
      profileVersionId: input.profileVersionId,
      symbol: input.symbol,
      setup: input.setup,
      triggerTime: input.triggerTime,
      barTime: input.barTime,
      candidateScore: input.score ?? null,
      reasonCodes: input.reasonCodes ?? [input.reasonCode],
      failedThresholds: { ...input.evidence, reasonCode: input.reasonCode, explanation: input.reason },
    });
  } catch (error) {
    console.error("V2 rejection audit persistence failed", {
      accountId: input.accountId, symbol: input.symbol, profileVersionId: input.profileVersionId,
      reasonCode: input.reasonCode,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}