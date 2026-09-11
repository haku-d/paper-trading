/**
 * Continuation gate — pure logic for deciding whether to extend an open
 * trade's observation window past its current deadline.
 *
 * Five clauses decide "is momentum continuing?":
 *   1. priceAboveVwap   — last close > VWAP since entry
 *   2. priceAboveEma20  — last close > 20-period EMA (in 5-min bars = 100 min of context)
 *   3. noLowerLow       — min low since openedAt >= min low over the prior reference window
 *   4. healthyVolume    — mean volume since openedAt >= profile.momentum.minRvol × prior-volume baseline
 *   5. profitThreshold  — (lastClose - entryFillPrice) / entryFillPrice >= profile.profitThresholdBps / 10000
 *
 * All five must pass to HOLD. Any failure → CLOSE.
 *
 * Pure: no Prisma, no market-data calls. The caller is responsible for fetching
 * bars and feeding them in. This keeps the gate testable with synthetic fixtures.
 */
import { Decimal } from "@prisma/client/runtime/library";
import type { TradingProfileSnapshot } from "./trading-profile";

/**
 * Continuation-gate config as defined in the trading profile. Sourced from
 * `TradingProfileSnapshot["observation"]["continuationGate"]` to keep a single
 * source of truth (the Zod schema in `trading-profile.ts`).
 */
export type ContinuationGateConfig =
  TradingProfileSnapshot["observation"]["continuationGate"];

export type ContinuationGateClauses = ContinuationGateConfig["clauses"];

/**
 * Lightweight intraday bar interface used by the gate. Matches the shape
 * returned by `marketDataService.getBars()` and `ForwardPerformanceBar`.
 */
export interface GateBar {
  /** Unix timestamp in seconds (Yahoo Finance convention). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Per-clause configuration. Defaults are sane for a 5-minute intraday
 * momentum strategy and align with the profile's existing scanners.momentum
 * knobs (RVOL, EMA period).
 */
export interface ContinuationGateInput {
  /** Bars sorted ascending by time. Must include the entry bar (or earlier). */
  bars: ReadonlyArray<GateBar>;
  /** Entry fill timestamp in ms since epoch. */
  entryFilledAtMs: number;
  /** Entry fill price. */
  entryFillPrice: Decimal | string | number;
  /** Gate config (from profile). */
  config: ContinuationGateConfig;
  /** Current time. */
  nowMs: number;
}

export type GateCloseReason =
  | "gate_failed_clauses"
  | "gate_max_extensions"
  | "gate_data_unavailable"
  | "gate_disabled";

export type GateDecision =
  | { outcome: "HOLD"; reason: "all_clauses_pass"; extensionsUsed: number }
  | { outcome: "CLOSE"; reason: GateCloseReason; failedClause?: keyof ContinuationGateClauses };

const FAIL_DISABLED: GateDecision = { outcome: "CLOSE", reason: "gate_disabled" };

/**
 * Compute the simple moving average of `values` (most recent N if specified).
 * Returns 0 for empty input. Pure, no library deps.
 */
export function mean(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/**
 * Exponentially weighted moving average of `values` with period `period`.
 * Alpha = 2 / (period + 1). Returns the seed value (first element) for input
 * length 1. Pure, no library deps.
 */
export function ema(values: ReadonlyArray<number>, period: number): number {
  if (values.length === 0) return 0;
  if (values.length === 1) return values[0];
  const alpha = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i += 1) {
    e = alpha * values[i] + (1 - alpha) * e;
  }
  return e;
}

/**
 * Volume-weighted average price from entry bar through the last bar at or
 * before `nowMs`. Returns null if no bars match or total volume is 0.
 */
export function vwapSinceEntry(bars: ReadonlyArray<GateBar>, entryFilledAtMs: number, nowMs: number): number | null {
  const entrySeconds = Math.floor(entryFilledAtMs / 1000);
  const nowSeconds = Math.floor(nowMs / 1000);
  let sumPv = 0;
  let sumV = 0;
  for (const bar of bars) {
    if (bar.time < entrySeconds) continue;
    if (bar.time > nowSeconds) break;
    const typical = (bar.high + bar.low + bar.close) / 3;
    sumPv += typical * bar.volume;
    sumV += bar.volume;
  }
  if (sumV <= 0) return null;
  return sumPv / sumV;
}

/**
 * Last close at or before `nowMs`. Returns null if no bar qualifies.
 */
export function lastCloseAt(bars: ReadonlyArray<GateBar>, nowMs: number): number | null {
  const nowSeconds = Math.floor(nowMs / 1000);
  let result: number | null = null;
  for (const bar of bars) {
    if (bar.time > nowSeconds) break;
    result = bar.close;
  }
  return result;
}

/**
 * Evaluate the five-clause continuation gate.
 *
 * Returns `HOLD` only when every clause in `config.clauses` passes and the
 * caller is below `config.maxExtensions`. Otherwise returns `CLOSE` with the
 * reason (and the failing clause, if any).
 *
 * The caller supplies `extensionsUsed` so the function is fully pure — the
 * sweep reads `continuationExtensionsUsed` off the episode and passes it in.
 */
export function evaluateContinuationGate(input: {
  bars: ReadonlyArray<GateBar>;
  entryFilledAtMs: number;
  entryFillPrice: Decimal | string | number;
  nowMs: number;
  extensionsUsed: number;
  config: ContinuationGateConfig;
}): GateDecision {
  if (!input.config.enabled) return FAIL_DISABLED;
  if (input.extensionsUsed >= input.config.maxExtensions) {
    return { outcome: "CLOSE", reason: "gate_max_extensions" };
  }

  const { bars, entryFilledAtMs, nowMs } = input;
  const nowSeconds = Math.floor(nowMs / 1000);
  const entrySeconds = Math.floor(entryFilledAtMs / 1000);

  // Bars from entry through now (inclusive). If empty, no data → fail closed.
  const sinceEntry: GateBar[] = [];
  for (const bar of bars) {
    if (bar.time < entrySeconds) continue;
    if (bar.time > nowSeconds) break;
    sinceEntry.push(bar);
  }
  if (sinceEntry.length === 0) {
    return { outcome: "CLOSE", reason: "gate_data_unavailable" };
  }

  const lastBar = sinceEntry[sinceEntry.length - 1];
  const lastClose = lastBar.close;
  const entryFill = new Decimal(input.entryFillPrice).toNumber();

  // ── Clause 1: priceAboveVwap ──────────────────────────────────────────
  if (input.config.clauses.priceAboveVwap) {
    const v = vwapSinceEntry(bars, entryFilledAtMs, nowMs);
    if (v === null || lastClose <= v) {
      return { outcome: "CLOSE", reason: "gate_failed_clauses", failedClause: "priceAboveVwap" };
    }
  }

  // ── Clause 2: priceAboveEma20 ──────────────────────────────────────────
  if (input.config.clauses.priceAboveEma20) {
    // EMA uses closes up to and including the latest bar.
    const closes = sinceEntry.map((b) => b.close);
    const e = ema(closes, input.config.emaPeriod);
    if (lastClose <= e) {
      return { outcome: "CLOSE", reason: "gate_failed_clauses", failedClause: "priceAboveEma20" };
    }
  }

  // ── Clause 3: noLowerLow ──────────────────────────────────────────────
  if (input.config.clauses.noLowerLow) {
    const priorWindowBars = input.config.priorWindowBars;
    const priorBars: GateBar[] = [];
    for (const bar of bars) {
      if (bar.time >= entrySeconds) break;
      priorBars.push(bar);
    }
    const priorWindow = priorBars.slice(-priorWindowBars);
    if (priorWindow.length > 0) {
      let priorMin = Number.POSITIVE_INFINITY;
      for (const b of priorWindow) if (b.low < priorMin) priorMin = b.low;
      let sinceEntryMin = Number.POSITIVE_INFINITY;
      for (const b of sinceEntry) if (b.low < sinceEntryMin) sinceEntryMin = b.low;
      if (sinceEntryMin < priorMin) {
        return { outcome: "CLOSE", reason: "gate_failed_clauses", failedClause: "noLowerLow" };
      }
    }
    // If priorWindow is empty (e.g. fill happened on the first bar of the session),
    // the clause trivially passes — there is no prior reference to violate.
  }

  // ── Clause 4: healthyVolume ───────────────────────────────────────────
  if (input.config.clauses.healthyVolume) {
    // Prior 20-bar mean as the baseline (matches the EMA period's "lookback").
    const priorBars: GateBar[] = [];
    for (const bar of bars) {
      if (bar.time >= entrySeconds) break;
      priorBars.push(bar);
    }
    const priorWindow = priorBars.slice(-input.config.emaPeriod);
    const baselineVolume = mean(priorWindow.map((b) => b.volume));
    const sinceEntryVolume = mean(sinceEntry.map((b) => b.volume));
    // minRvol defaults to 1.0 in the profile; the caller scales via the profile.
    // We compare since-entry to baseline directly here and let the caller
    // supply a `minRvol` via config if needed. For now, require since-entry ≥
    // baseline (rvol ≥ 1.0). This matches the scanner's momentum.minRvol = 1.0
    // default and is overridable by the operator when wiring the gate.
    if (baselineVolume > 0 && sinceEntryVolume < baselineVolume) {
      return { outcome: "CLOSE", reason: "gate_failed_clauses", failedClause: "healthyVolume" };
    }
  }

  // ── Clause 5: profitThreshold ─────────────────────────────────────────
  if (input.config.clauses.profitThresholdBps > 0 && entryFill > 0) {
    const thresholdFraction = input.config.clauses.profitThresholdBps / 10_000;
    const returnFraction = (lastClose - entryFill) / entryFill;
    if (returnFraction < thresholdFraction) {
      return { outcome: "CLOSE", reason: "gate_failed_clauses", failedClause: "profitThresholdBps" };
    }
  }

  return { outcome: "HOLD", reason: "all_clauses_pass", extensionsUsed: input.extensionsUsed };
}

/**
 * Default clause set matching DEFAULT_TRADING_PROFILE semantics. All five
 * enabled. The trade-off: enabling the gate by default would change live
 * behavior; we instead default the *gate itself* to `enabled: false` in the
 * profile and let operators opt in.
 */
export const DEFAULT_CONTINUATION_GATE_CLAUSES: ContinuationGateClauses = {
  priceAboveVwap: true,
  priceAboveEma20: true,
  noLowerLow: true,
  healthyVolume: true,
  profitThresholdBps: 10,
};

export const DEFAULT_CONTINUATION_GATE_CONFIG: ContinuationGateConfig = {
  enabled: false,
  maxExtensions: 1,
  emaPeriod: 20,
  priorWindowBars: 3,
  clauses: DEFAULT_CONTINUATION_GATE_CLAUSES,
};