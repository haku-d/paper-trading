import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";

const positiveInt = z.number().int().positive();

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");

/**
 * Default bar horizons used to evaluate how long a momentum trade should be held.
 *
 * +1, +2 are short-term reaction; +3 is the current default observation window;
 * +4, +6, +9, +12 probe whether longer holds produce better risk-adjusted returns.
 *
 * Each value is the number of bars forward from the entry bar (inclusive of
 * the entry bar's close-to-close return of 0 at the +0 horizon, which is
 * intentionally omitted).
 */
export const DEFAULT_FORWARD_HORIZONS_BARS: readonly number[] = [1, 2, 3, 4, 6, 9, 12];

export const ForwardPerformanceHorizonRowSchema = z.object({
  horizonBars: positiveInt,
  tradeCount: z.number().int().nonnegative(),
  avgReturn: decimalString,
  winRate: decimalString,
  mae: decimalString,
  mfe: decimalString,
}).strict();

export type ForwardPerformanceHorizonRow = z.infer<typeof ForwardPerformanceHorizonRowSchema>;

export const ForwardPerformanceTableSchema = z.object({
  horizons: z.array(ForwardPerformanceHorizonRowSchema).min(1),
}).strict();

export type ForwardPerformanceTable = z.infer<typeof ForwardPerformanceTableSchema>;

/**
 * Lightweight intraday bar used by the forward-performance sweep. Mirrors the
 * market-data `Bar` interface but is intentionally narrow so the backtester
 * can construct fixtures without dragging in the rest of the market-data
 * module.
 */
export interface ForwardPerformanceBar {
  time: number; // Unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SweepForwardPerformanceInput {
  /** Per-signal entry context: `barTime` is the trigger bar (in ms). */
  signals: ReadonlyArray<{
    signalId: string;
    symbol: string;
    barTime: number; // ms since epoch
  }>;
  /** Intraday bars per symbol, sorted ascending by `time`. */
  barsBySymbol: Readonly<Record<string, ReadonlyArray<ForwardPerformanceBar>>>;
  /** Forward horizons in bars; defaults to {@link DEFAULT_FORWARD_HORIZONS_BARS}. */
  horizons?: ReadonlyArray<number>;
}

function decimal(value: number): Decimal {
  return new Decimal(value);
}

function money(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function pct(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

/**
 * Locate the first bar whose timestamp is strictly greater than the entry
 * bar's timestamp, since `barTime` on a setup signal is the bar that *triggered*
 * the entry — the forward sweep starts at the next available bar.
 */
function findEntryBarIndex(bars: ReadonlyArray<ForwardPerformanceBar>, entryBarTimeMs: number): number {
  const entrySeconds = Math.floor(entryBarTimeMs / 1000);
  for (let index = 0; index < bars.length; index += 1) {
    if (bars[index].time > entrySeconds) return index;
  }
  return -1;
}

function emptyRow(horizonBars: number): ForwardPerformanceHorizonRow {
  return {
    horizonBars,
    tradeCount: 0,
    avgReturn: "0.0000",
    winRate: "0.0000",
    mae: "0.0000",
    mfe: "0.0000",
  };
}

/**
 * Sweep every (signal, horizon) pair and aggregate return / win rate / MAE /
 * MFE in price space (not R-multiples).
 *
 * - `avgReturn` is mean of close-to-close return relative to the entry bar's close, in percent.
 * - `winRate` is `wins / tradeCount` (a win is `return > 0`), in [0, 1].
 * - `mae` is the mean of per-trade max adverse excursion (entry close minus
 *   the min low from entry bar through horizon bar), in absolute price units.
 *   Always ≤ 0.
 * - `mfe` is the mean of per-trade max favorable excursion (max high minus
 *   entry close), in absolute price units. Always ≥ 0.
 *
 * Missing bar coverage at a given horizon produces `tradeCount: 0` for that
 * row (the metric fields remain `"0.0000"`).
 */
export function sweepForwardPerformance(input: SweepForwardPerformanceInput): ForwardPerformanceTable {
  const horizons = input.horizons ?? DEFAULT_FORWARD_HORIZONS_BARS;
  const normalizedHorizons = [...new Set(horizons.filter((h) => Number.isInteger(h) && h > 0))].sort((a, b) => a - b);
  if (normalizedHorizons.length === 0) {
    return { horizons: [] };
  }

  type Accumulator = {
    horizonBars: number;
    tradeCount: number;
    sumReturn: Decimal;
    wins: number;
    sumMae: Decimal;
    sumMfe: Decimal;
  };

  const accumulators = new Map<number, Accumulator>(
    normalizedHorizons.map((h) => [
      h,
      { horizonBars: h, tradeCount: 0, sumReturn: decimal(0), wins: 0, sumMae: decimal(0), sumMfe: decimal(0) },
    ]),
  );

  for (const signal of input.signals) {
    const bars = input.barsBySymbol[signal.symbol];
    if (!bars || bars.length === 0) continue;

    const entryIndex = findEntryBarIndex(bars, signal.barTime);
    if (entryIndex === -1) continue;

    const entryClose = decimal(bars[entryIndex].close);
    if (entryClose.lte(0)) continue;

    for (const horizon of normalizedHorizons) {
      const horizonIndex = entryIndex + horizon;
      if (horizonIndex >= bars.length) continue;

      const horizonBar = bars[horizonIndex];
      const horizonClose = decimal(horizonBar.close);
      const tradeReturnPct = horizonClose.sub(entryClose).div(entryClose).mul(100);
      const minLowSoFar = Decimal.min(
        ...bars.slice(entryIndex, horizonIndex + 1).map((bar) => decimal(bar.low)),
      );
      const maxHighSoFar = Decimal.max(
        ...bars.slice(entryIndex, horizonIndex + 1).map((bar) => decimal(bar.high)),
      );
      const mae = minLowSoFar.sub(entryClose);
      const mfe = maxHighSoFar.sub(entryClose);

      const acc = accumulators.get(horizon)!;
      acc.tradeCount += 1;
      acc.sumReturn = acc.sumReturn.plus(tradeReturnPct);
      if (tradeReturnPct.gt(0)) acc.wins += 1;
      acc.sumMae = acc.sumMae.plus(mae);
      acc.sumMfe = acc.sumMfe.plus(mfe);
    }
  }

  const rows: ForwardPerformanceHorizonRow[] = [];
  for (const horizon of normalizedHorizons) {
    const acc = accumulators.get(horizon)!;
    if (acc.tradeCount === 0) {
      rows.push(emptyRow(horizon));
      continue;
    }
    const count = decimal(acc.tradeCount);
    rows.push({
      horizonBars: horizon,
      tradeCount: acc.tradeCount,
      avgReturn: pct(acc.sumReturn.div(count)),
      winRate: pct(decimal(acc.wins).div(count)),
      mae: money(acc.sumMae.div(count)),
      mfe: money(acc.sumMfe.div(count)),
    });
  }

  return ForwardPerformanceTableSchema.parse({ horizons: rows });
}
