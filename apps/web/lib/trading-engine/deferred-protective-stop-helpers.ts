import { Decimal } from "@prisma/client/runtime/library";

/**
 * Round a fill timestamp up to the close of the bar it falls in.
 *
 * Bar boundaries are aligned to multiples of `barIntervalMinutes` from the
 * Unix epoch. A fill at 18:00:27 with a 5-minute bar interval falls in the
 * bar [18:00, 18:05), so the bar close is 18:05:00. A fill that lands
 * exactly on a bar boundary (e.g. 18:00:00.000) is treated as belonging to
 * that bar [18:00, 18:05), so the close is 18:05:00 — one full interval
 * after the boundary. This guarantees progress past the fill time so the
 * deferred placement never resolves to "now" itself.
 *
 * Defensive: if `barIntervalMinutes` is non-positive, returns the fill
 * timestamp unchanged so callers don't silently produce an infinite loop.
 */
export function nextBarBoundaryClose(fillTime: Date, barIntervalMinutes: number): Date {
  if (barIntervalMinutes <= 0) return fillTime;
  const intervalMs = barIntervalMinutes * 60_000;
  const raw = fillTime.getTime();
  const bucketStart = Math.floor(raw / intervalMs) * intervalMs;
  return new Date(bucketStart + intervalMs);
}

/**
 * Compute the protective-stop price anchored to the entry bar's close.
 *
 * Risk distance is preserved: `stop = entry_bar_close - (entry_limit - planned_stop)`.
 *
 * Falls back to `plannedStopPrice` if either input is missing — same risk
 * envelope as before, just no bar-close tightening.
 */
export function computeDeferredProtectiveStopPrice(input: {
  entryLimitPrice: Decimal | string | number;
  plannedStopPrice: Decimal | string | number;
  entryBarClose: Decimal | string | number | null;
  tickSize: Decimal | string | number;
}): Decimal {
  const entryLimit = new Decimal(input.entryLimitPrice);
  const plannedStop = new Decimal(input.plannedStopPrice);
  const riskDistance = entryLimit.minus(plannedStop);
  if (riskDistance.lte(0)) return plannedStop;

  if (input.entryBarClose === null || input.entryBarClose === undefined) {
    return plannedStop;
  }
  const barClose = new Decimal(input.entryBarClose);
  const candidate = barClose.minus(riskDistance);
  // Never widen the stop beyond the planned level.
  return Decimal.max(candidate, plannedStop).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}
