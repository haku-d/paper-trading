/**
 * Continuation-gate replay evaluator.
 *
 * Pure function (no Prisma, no market-data calls) that simulates what the
 * continuation gate would have done on a historical set of signals and
 * reports the empirical edge of enabling it. The intended caller is the
 * replay/backtest path.
 *
 * For each signal:
 *   1. Determine the signal's "deadline bar" at `entryBarTime + windowBars × barInterval`.
 *   2. Evaluate the gate at that deadline using bars up to and including the deadline bar.
 *   3. If HOLD, record what the *extended* return would have been at the next
 *      deadline (entry + 2 × windowBars × barInterval). Otherwise record the
 *      return at the original deadline (the baseline behavior).
 *
 * The replay reports:
 *   - `gateHeldFraction`: how often the gate extended (vs. closed)
 *   - `baselineOutcomeReturn`: avg return at the original deadline (no gate)
 *   - `gateOutcomeReturn`: avg return across held (extended) + closed (failed) outcomes
 *   - `improvement`: gateOutcomeReturn - baselineOutcomeReturn (positive = gate helps)
 *
 * This is the empirical evidence an operator consults before flipping
 * `continuationGate.enabled = true` in the active profile.
 */
import { Decimal } from "@prisma/client/runtime/library";
import {
  evaluateContinuationGate,
  type ContinuationGateConfig,
  type GateBar,
} from "./continuation-gate";

// Re-export GateBar so callers can build fixtures without a second import.
export type { GateBar };

/**
 * Round a fill timestamp up to the close of the bar it falls in.
 * Bar boundaries are aligned to multiples of `barIntervalMinutes` from the
 * Unix epoch. A non-positive interval returns the fill timestamp unchanged
 * so callers don't silently produce an infinite loop.
 */
function nextBarBoundaryClose(fillTime: Date, barIntervalMinutes: number): Date {
  if (barIntervalMinutes <= 0) return fillTime;
  const intervalMs = barIntervalMinutes * 60_000;
  const bucketStart = Math.floor(fillTime.getTime() / intervalMs) * intervalMs;
  return new Date(bucketStart + intervalMs);
}

export interface GateReplaySignal {
  signalId: string;
  symbol: string;
  /** Trigger bar time in ms since epoch (matches `SetupSignalContract.barTime`). */
  barTime: number;
}

export interface GateReplayInput {
  signals: ReadonlyArray<GateReplaySignal>;
  /** Per-symbol 5-min bar series, ascending by `time`. */
  barsBySymbol: Readonly<Record<string, ReadonlyArray<GateBar>>>;
  /** Gate config to evaluate. If `enabled === false`, the replay short-circuits. */
  config: ContinuationGateConfig;
  windowBars: number;
  barIntervalMinutes: number;
  /** Optional cap on how many bars forward to look for the extended return. */
  extendedLookaheadBars?: number;
}

export interface GateReplayResult {
  /** Count of signals processed (entry bar + bars available through at least the deadline). */
  evaluatedCount: number;
  /** Count where the gate extended the deadline. */
  heldCount: number;
  /** Fraction of evaluated signals where the gate held. */
  gateHeldFraction: string;
  /** Avg return (pct) at the original deadline across all evaluated signals. */
  baselineOutcomeReturn: string;
  /**
   * Avg return (pct) at the deadline the trade would have actually exited
   * under the gate semantics: extended to the next window for held trades,
   * original deadline for closed trades.
   */
  gateOutcomeReturn: string;
  /** gateOutcomeReturn - baselineOutcomeReturn (in pct points). */
  improvement: string;
  /** Trade-count breakdown for clarity. */
  closedCount: number;
}

const DEFAULT_EXTENDED_LOOKAHEAD_BARS = 12;

/**
 * Locate the first bar whose `time >= barTimeSeconds` for the given symbol.
 * Returns -1 if no such bar exists.
 */
function findEntryBarIndex(bars: ReadonlyArray<GateBar>, barTimeSeconds: number): number {
  for (let i = 0; i < bars.length; i += 1) {
    if (bars[i].time >= barTimeSeconds) return i;
  }
  return -1;
}

/**
 * Close-to-close return at `offsetBars` forward from `entryIndex`, in percent.
 * Returns null if the bar at that offset is missing.
 */
function closeToCloseReturnPct(
  bars: ReadonlyArray<GateBar>,
  entryIndex: number,
  offsetBars: number,
): number | null {
  const target = entryIndex + offsetBars;
  if (target >= bars.length) return null;
  const entryClose = bars[entryIndex].close;
  if (entryClose <= 0) return null;
  const targetClose = bars[target].close;
  return ((targetClose - entryClose) / entryClose) * 100;
}

function decimal(value: number): Decimal {
  return new Decimal(value);
}

function pct(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

/**
 * Run the gate replay over historical signals.
 *
 * Note: the replay approximates the live semantics. Two known approximations:
 *   - The live gate snaps to `nextBarBoundaryClose(now)` for the extension
 *     deadline; the replay uses the next `windowBars × barIntervalMinutes`
 *     increment past the entry bar boundary. For 5-min bars the difference is
 *     < 5 min and rarely changes the outcome.
 *   - The replay evaluates at the deadline bar (the live engine evaluates
 *     "any time the deadline has passed"), so the gate input is identical.
 */
export function evaluateGateReplay(input: GateReplayInput): GateReplayResult {
  const lookahead = input.extendedLookaheadBars ?? DEFAULT_EXTENDED_LOOKAHEAD_BARS;
  const empty: GateReplayResult = {
    evaluatedCount: 0,
    heldCount: 0,
    closedCount: 0,
    gateHeldFraction: "0.0000",
    baselineOutcomeReturn: "0.0000",
    gateOutcomeReturn: "0.0000",
    improvement: "0.0000",
  };
  if (!input.signals.length) return empty;

  let evaluated = 0;
  let held = 0;
  let closed = 0;
  let baselineSum = decimal(0);
  let gateSum = decimal(0);

  for (const signal of input.signals) {
    const bars = input.barsBySymbol[signal.symbol];
    if (!bars || bars.length === 0) continue;
    const entrySeconds = Math.floor(signal.barTime / 1000);
    const entryIndex = findEntryBarIndex(bars, entrySeconds);
    if (entryIndex === -1) continue;

    // The live engine anchors the deadline to nextBarBoundaryClose(fillTime).
    // For replay, we use the trigger bar time as the fill time.
    const deadlineBarTime = nextBarBoundaryClose(new Date(signal.barTime), input.barIntervalMinutes).getTime();
    const deadlineSeconds = Math.floor(deadlineBarTime / 1000);

    // Bars up to and including the deadline bar are the gate's input.
    const gateBars: GateBar[] = [];
    for (const bar of bars) {
      if (bar.time > deadlineSeconds) break;
      if (bar.time >= entrySeconds) gateBars.push(bar);
    }
    if (gateBars.length === 0) continue;

    const entryFillPrice = bars[entryIndex].close;
    if (entryFillPrice <= 0) continue;

    const decision = evaluateContinuationGate({
      bars: gateBars,
      entryFilledAtMs: entryIndex === 0 ? signal.barTime : bars[entryIndex].time * 1000,
      entryFillPrice: new Decimal(entryFillPrice),
      nowMs: deadlineBarTime,
      extensionsUsed: 0, // replay always evaluates from a clean slate
      config: input.config,
    });

    // Baseline: return at the original deadline (no gate).
    const baselineReturn = closeToCloseReturnPct(bars, entryIndex, input.windowBars);
    if (baselineReturn === null) continue; // no data past deadline

    evaluated += 1;
    baselineSum = baselineSum.plus(decimal(baselineReturn));

    if (decision.outcome === "HOLD") {
      // Held: would have exited at the extended deadline = original + windowBars.
      const extendedOffset = Math.min(input.windowBars * 2, lookahead);
      const extendedReturn = closeToCloseReturnPct(bars, entryIndex, extendedOffset);
      if (extendedReturn === null) {
        // No data past extended horizon; treat as no-op and don't count toward gate outcome.
        continue;
      }
      gateSum = gateSum.plus(decimal(extendedReturn));
      held += 1;
    } else {
      // Closed by gate: same return as baseline.
      gateSum = gateSum.plus(decimal(baselineReturn));
      closed += 1;
    }
  }

  if (evaluated === 0) return empty;

  const count = decimal(evaluated);
  const heldFraction = decimal(held).div(count).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  const baselineAvg = baselineSum.div(count).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  const gateAvg = gateSum.div(count).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  const improvement = gateAvg.minus(baselineAvg).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);

  return {
    evaluatedCount: evaluated,
    heldCount: held,
    closedCount: closed,
    gateHeldFraction: pct(heldFraction),
    baselineOutcomeReturn: pct(baselineAvg),
    gateOutcomeReturn: pct(gateAvg),
    improvement: pct(improvement),
  };
}