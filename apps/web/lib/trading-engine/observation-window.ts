import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { attributeFillToTrade, exitTradeEpisode } from "./trade-lifecycle";
import { releaseRiskReservation } from "./risk-reservations";
import { journalOrderEvent } from "./journal";
import {
  evaluateContinuationGate,
  type ContinuationGateConfig,
  type GateBar,
} from "./continuation-gate";

/**
 * Round a timestamp up to the close of the bar it falls in. Bar boundaries
 * are aligned to multiples of `barIntervalMinutes` from the Unix epoch.
 *
 * A non-positive interval returns the timestamp unchanged so callers don't
 * silently produce an infinite loop.
 *
 * Exported so the planning layer can use the same anchor as the observation
 * sweep: `nextBarBoundaryClose(fillTime) + windowBars × barInterval`. Without
 * this, the initial `observationDeadline` is computed as
 * `asOf + windowBars × barInterval` (ms-aligned from the exact fill timestamp)
 * and an entry at 17:35:12 with `windowBars=1, interval=5` lands at 17:40:12 —
 * still inside the entry bar — instead of the entry bar's close (17:40:00)
 * plus one observation bar (17:45:00).
 */
export function nextBarBoundaryClose(
  fillTime: Date,
  barIntervalMinutes: number,
): Date {
  if (barIntervalMinutes <= 0) return fillTime;
  const intervalMs = barIntervalMinutes * 60_000;
  const bucketStart = Math.floor(fillTime.getTime() / intervalMs) * intervalMs;
  return new Date(bucketStart + intervalMs);
}

export interface ObservationWindowSweepInput {
  accountId?: string;
  now?: Date;
  /**
   * Continuation-gate config from the active trading profile, or null/undefined
   * to skip the gate. When `null`, behavior matches the pre-gate baseline:
   * every episode past its deadline is force-closed with exitReason
   * "window_expired".
   *
   * The caller (order-monitor) is responsible for resolving the active
   * profile's gate config once per poll cycle and passing it in. The sweep
   * itself does not look up profiles.
   */
  gateConfig?: ContinuationGateConfig | null;
  /** Window size in bars for the deadline extension (from the active profile). */
  windowBars?: number;
  /** Bar interval in minutes for the deadline extension (from the active profile). */
  barIntervalMinutes?: number;
}

export interface ObservationWindowSweepResult {
  sweptCount: number;
  extendedCount: number;
  tradeIds: string[];
  exitOrderIds: string[];
}

/**
 * Force-close every open trade episode whose `observationDeadline` has passed.
 *
 * For each past-deadline episode:
 *   0. (Optional) evaluate the continuation gate. If it returns HOLD, atomically
 *      extend the deadline by another observation window (snapped to the next
 *      bar boundary). If extension fails (optimistic-lock miss), skip silently.
 *      If HOLD but maxExtensions reached, fall through to CLOSE with
 *      exitReason = "gate_max_extensions".
 *   1. Read the current `Position.quantity` for the symbol/account.
 *   2. Place a market SELL order with `clientOrderId = window-expired-exit:{planId}`
 *      (stable, idempotent on re-run).
 *   3. Drive the order through the fill engine so `_executeFill` decrements the
 *      position ledger to zero and attributes the exit fill to the trade episode.
 *   4. Call `exitTradeEpisode` to mark the episode CLOSED, cancel any leftover
 *      protective stop, and complete the plan.
 *   5. Release the consumed risk reservation.
 *
 * Exit reasons:
 *   - "window_expired"            — deadline passed, gate disabled or N/A
 *   - "gate_failed_clauses"       — gate enabled, at least one clause failed
 *   - "gate_max_extensions"       — gate enabled, deadline extended `maxExtensions` times already
 *   - "gate_data_unavailable"     — gate enabled, bars missing at evaluation time
 *
 * Idempotent: re-running the sweep is safe because (a) `Order.upsert` on
 * `clientOrderId` prevents duplicate orders, (b) `exitTradeEpisode`
 * short-circuits when `status !== "OPEN"`, and (c) the optimistic-lock
 * `where: { observationDeadline: original }` on the extension update
 * guarantees only one sweep can extend a given deadline.
 *
 * Called from `startOrderMonitor()` on every poll.
 */
export async function runObservationWindowSweep(
  input: ObservationWindowSweepInput = {},
): Promise<ObservationWindowSweepResult> {
  const now = input.now ?? new Date();
  const episodes = await prisma.tradeEpisode.findMany({
    where: {
      status: "OPEN",
      observationDeadline: { lte: now, not: null },
      ...(input.accountId ? { accountId: input.accountId } : {}),
    },
    select: {
      id: true,
      accountId: true,
      planId: true,
      symbol: true,
      openedAt: true,
      observationDeadline: true,
      continuationExtensionsUsed: true,
      lastGateEvaluationAt: true,
    },
  });

  const sweptTradeIds: string[] = [];
  const extendedTradeIds: string[] = [];
  const exitOrderIds: string[] = [];

  for (const episode of episodes) {
    try {
      // ── Step 0: continuation gate (if enabled) ────────────────────────
      const gateDecision = await evaluateGateForEpisode(
        episode,
        input.gateConfig,
        input.windowBars ?? 3,
        input.barIntervalMinutes ?? 5,
        now,
      );
      if (gateDecision.kind === "EXTEND") {
        const extended = await extendEpisodeDeadline({
          episodeId: episode.id,
          fromDeadline: episode.observationDeadline!,
          windowBars: gateDecision.windowBars,
          barIntervalMinutes: gateDecision.barIntervalMinutes,
          now,
        });
        if (extended) {
          extendedTradeIds.push(episode.id);
          continue; // skip exit path
        }
        // Extension lost the optimistic lock → another sweep already moved this episode.
        // Skip silently; the next sweep will see the new deadline.
        continue;
      }

      const exitReason = gateDecision.kind === "CLOSE"
        ? gateDecision.exitReason
        : "window_expired";

      const exitOrderId = await placeWindowExpiredExitOrder({
        accountId: episode.accountId,
        planId: episode.planId,
        tradeId: episode.id,
        symbol: episode.symbol,
        now,
      });
      if (exitOrderId) exitOrderIds.push(exitOrderId);

      const closed = await exitTradeEpisode({
        tradeId: episode.id,
        exitReason,
        now,
      });
      if (!closed.closed) continue;

      const reservation = await prisma.riskReservation.findFirst({
        where: { riskDecision: { tradePlan: { id: episode.planId } } },
        select: {
          id: true,
          accountId: true,
          sessionId: true,
          riskAmount: true,
          cashAmount: true,
          status: true,
        },
      });
      if (reservation && reservation.status === "CONSUMED" && reservation.sessionId) {
        await releaseRiskReservation({
          reservationId: reservation.id,
          accountId: reservation.accountId,
          sessionId: reservation.sessionId,
          riskAmount: reservation.riskAmount,
          cashAmount: reservation.cashAmount,
          reason: `trade-${exitReason}`,
          now,
        });
      }
      sweptTradeIds.push(episode.id);
    } catch (error) {
      console.error(
        `[ObservationWindowSweep] Failed to force-close trade ${episode.id}:`,
        error,
      );
    }
  }

  if (sweptTradeIds.length > 0 || extendedTradeIds.length > 0) {
    console.log("[ObservationWindowSweep] Sweep complete", {
      sweptCount: sweptTradeIds.length,
      extendedCount: extendedTradeIds.length,
      tradeIds: sweptTradeIds,
      extendedTradeIds,
      exitOrderIds,
      now: now.toISOString(),
    });
  }

  return {
    sweptCount: sweptTradeIds.length,
    extendedCount: extendedTradeIds.length,
    tradeIds: sweptTradeIds,
    exitOrderIds,
  };
}

/**
 * Episode shape used by the gate evaluation. Mirrors the `select` in
 * `runObservationWindowSweep`.
 */
interface EpisodeForGate {
  id: string;
  accountId: string;
  planId: string;
  symbol: string;
  openedAt: Date | null;
  observationDeadline: Date | null;
  continuationExtensionsUsed: number;
  lastGateEvaluationAt: Date | null;
}

type GateDecisionResult =
  | { kind: "SKIP" } // gate disabled or inputs missing — fall through to standard exit
  | { kind: "EXTEND"; windowBars: number; barIntervalMinutes: number }
  | { kind: "CLOSE"; exitReason: "gate_failed_clauses" | "gate_max_extensions" | "gate_data_unavailable" };

/**
 * Evaluate the continuation gate for one episode. Returns SKIP if the gate is
 * disabled, the caller didn't supply config, or required inputs are missing.
 *
 * On HOLD, returns EXTEND with the bar/window params so the caller can compute
 * the next deadline.
 *
 * On any CLOSE outcome, returns CLOSE with a structured exit reason. The
 * caller passes this through to `exitTradeEpisode` so journal and dashboard
 * show the operator-visible reason.
 *
 * Never throws; bar-fetch failures become `gate_data_unavailable`.
 */
async function evaluateGateForEpisode(
  episode: EpisodeForGate,
  gateConfig: ContinuationGateConfig | null | undefined,
  windowBars: number,
  barIntervalMinutes: number,
  now: Date,
): Promise<GateDecisionResult> {
  if (!gateConfig || !gateConfig.enabled) return { kind: "SKIP" };

  // Fetch the entry fill price from the ENTRY order leg.
  const entryLeg = await prisma.tradeOrderLeg.findFirst({
    where: { tradeId: episode.id, role: "ENTRY" },
    select: { order: { select: { filledAvgPrice: true, filledAt: true } } },
  });
  const entryFilledAt = entryLeg?.order?.filledAt ?? episode.openedAt;
  const entryFillPrice = entryLeg?.order?.filledAvgPrice;
  if (!entryFilledAt || !entryFillPrice) {
    return { kind: "CLOSE", exitReason: "gate_data_unavailable" };
  }

  // Fetch bars. Use the bar interval that matches the profile.
  let bars: GateBar[] = [];
  try {
    const result = await marketDataService.getBars(
      episode.symbol,
      `${barIntervalMinutes}m`,
      "5d",
    );
    bars = result.bars.map((b) => ({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
  } catch (error) {
    console.error(
      `[ObservationWindowSweep] Bar fetch failed for ${episode.symbol}:`,
      error,
    );
    return { kind: "CLOSE", exitReason: "gate_data_unavailable" };
  }

  const decision = evaluateContinuationGate({
    bars,
    entryFilledAtMs: entryFilledAt.getTime(),
    entryFillPrice: new Decimal(entryFillPrice),
    nowMs: now.getTime(),
    extensionsUsed: episode.continuationExtensionsUsed,
    config: gateConfig,
  });

  if (decision.outcome === "HOLD") {
    return { kind: "EXTEND", windowBars, barIntervalMinutes };
  }

  // decision.outcome === "CLOSE"; map the gate reason to the exit reason.
  switch (decision.reason) {
    case "gate_max_extensions":
      return { kind: "CLOSE", exitReason: "gate_max_extensions" };
    case "gate_data_unavailable":
      return { kind: "CLOSE", exitReason: "gate_data_unavailable" };
    case "gate_failed_clauses":
    case "gate_disabled":
    default:
      return { kind: "CLOSE", exitReason: "gate_failed_clauses" };
  }
}

/**
 * Atomically extend the trade episode's observation deadline. Returns true
 * if this sweep won the race; false if a concurrent sweep already moved the
 * episode past this deadline (silent skip — the next sweep will pick it up).
 *
 * The new deadline is snapped to the next bar boundary so it stays aligned
 * with the deferred-protective-stop anchor used elsewhere in the engine.
 */
async function extendEpisodeDeadline(input: {
  episodeId: string;
  fromDeadline: Date;
  windowBars: number;
  barIntervalMinutes: number;
  now: Date;
}): Promise<boolean> {
  const newDeadline = new Date(
    nextBarBoundaryClose(input.now, input.barIntervalMinutes).getTime()
      + input.windowBars * input.barIntervalMinutes * 60_000,
  );

  const result = await prisma.tradeEpisode.updateMany({
    where: {
      id: input.episodeId,
      status: "OPEN",
      observationDeadline: input.fromDeadline,
    },
    data: {
      observationDeadline: newDeadline,
      continuationExtensionsUsed: { increment: 1 },
      lastGateEvaluationAt: input.now,
    },
  });

  if (result.count === 0) return false;

  // Operator-visible signal: console log line emitted by the caller already
  // includes the extended trade id. We deliberately do not journal this as
  // an `ORDER_SUBMITTED` event because no order was created — the journal
  // schema requires a real orderId. A future enhancement could add a
  // `TRADE_EXTENDED` journal event type; for now, the structured console log
  // is the audit trail.
  return true;
}

interface PlaceWindowExpiredExitOrderInput {
  accountId: string;
  planId: string;
  tradeId: string;
  symbol: string;
  now: Date;
}

/**
 * Create (or fetch the existing) market SELL exit order, then drive it through
 * the fill engine. Returns the order id, or null if no exit was needed
 * (e.g. position ledger is already at zero).
 */
async function placeWindowExpiredExitOrder(input: PlaceWindowExpiredExitOrderInput): Promise<string | null> {
  const clientOrderId = `window-expired-exit:${input.planId}`;
  const existing = await prisma.order.findUnique({
    where: { clientOrderId },
    select: { id: true, status: true, filledQty: true, qty: true },
  });

  if (existing) {
    // Re-run path: ensure the order has been driven through the fill engine at
    // least once. If it's still pending and hasn't filled yet, dispatch it now.
    if (existing.status === "PENDING_NEW") {
      await fillEngine.processNewOrder(existing.id);
    }
    return existing.id;
  }

  const position = await prisma.position.findUnique({
    where: { accountId_symbol: { accountId: input.accountId, symbol: input.symbol } },
    select: { quantity: true, reservedQty: true },
  });
  const openQty = position ? new Decimal(position.quantity).sub(new Decimal(position.reservedQty ?? 0)) : new Decimal(0);
  if (openQty.lte(0)) {
    // Position already at zero (e.g. manual close). Nothing to do.
    return null;
  }

  const order = await prisma.order.upsert({
    where: { clientOrderId },
    create: {
      accountId: input.accountId,
      clientOrderId,
      symbol: input.symbol,
      side: "SELL",
      orderType: "MARKET",
      timeInForce: "DAY",
      extendedHours: false,
      qty: openQty.toFixed(8),
      limitPrice: null,
      stopPrice: null,
      reservedCash: new Decimal(0),
      reservedQty: openQty.toFixed(8),
      status: "PENDING_NEW",
    },
    update: {},
    select: { id: true },
  });

  await fillEngine.processNewOrder(order.id);

  // Create the matching TradeOrderLeg so the fill gets attributed to this
  // episode. Without the leg, `attributeFillToTrade` would return false and
  // `storeRealizedPnlFromAttributions` (called inside `exitTradeEpisode`) would
  // see no exit fill — leaving `tradeEpisode.realizedPnl` at its default 0.
  // Idempotent via the @@unique([tradeId, role]) index on trade_order_legs.
  await prisma.tradeOrderLeg.upsert({
    where: { tradeId_role: { tradeId: input.tradeId, role: "EMERGENCY_EXIT" } },
    create: {
      tradeId: input.tradeId,
      planId: input.planId,
      orderId: order.id,
      role: "EMERGENCY_EXIT",
      intendedQty: openQty.toFixed(8),
    },
    update: { orderId: order.id },
  });

  // Synchronously attribute the fill(s) for this order. By default the order
  // monitor's fill reconciler would attribute on its next 5s poll, but
  // `exitTradeEpisode` runs immediately after and reads from the attribution
  // rows to compute realizedPnl — so we have to attribute here.
  const sweepFills = await prisma.fill.findMany({
    where: { orderId: order.id },
    select: { id: true },
  });
  for (const fillRow of sweepFills) {
    const fill = await prisma.fill.findUnique({ where: { id: fillRow.id } });
    if (fill) await attributeFillToTrade({ fill });
  }

  // Best-effort journal entry. Failures here must not block the sweep.
  try {
    const userId = await prisma.account.findUnique({
      where: { id: input.accountId },
      select: { userId: true },
    });
    if (userId) {
      await journalOrderEvent({
        userId: userId.userId,
        accountId: input.accountId,
        eventType: "ORDER_SUBMITTED",
        orderId: order.id,
        planId: input.planId,
        tradeId: input.tradeId,
        symbol: input.symbol,
        order: {
          role: "EMERGENCY_EXIT",
          side: "SELL",
          orderType: "MARKET",
          timeInForce: "DAY",
          quantity: openQty.toFixed(8),
          idempotencyKey: clientOrderId,
        },
        occurredAt: input.now,
      });
    }
  } catch (error) {
    console.error(`[ObservationWindowSweep] Journal emit failed for exit order ${order.id}:`, error);
  }

  return order.id;
}