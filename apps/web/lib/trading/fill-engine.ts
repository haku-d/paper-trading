// ─────────────────────────────────────────────────────
// SimulatedFillEngine
//
// Handles the full order lifecycle for sandbox accounts:
//   MARKET  → fills immediately at current price ± slippage
//   LIMIT   → queued; filled by order monitor when price conditions met
//   STOP    → queued; triggered when price crosses stop level
//   DAY     → expired by order monitor at/after the XTSE session close
//
// On every fill:
//   1. Insert Fill record
//   2. Update Order (status, filledQty, filledAvgPrice, filledAt)
//   3. Upsert Position (FIFO cost basis)
//   4. Debit/credit Account.cashBalance
//   5. Insert Transaction record
//   6. Insert EquitySnapshot
// ─────────────────────────────────────────────────────

import { Decimal } from "@prisma/client/runtime/library";
import type { Account, Order, OrderSide, OrderStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { Quote } from "@/lib/market-data/types";
import { isXtseDayOrderExpiryTime } from "@/lib/trading-engine/xtse-calendar";
import { reconcileAutonomousPaperFills } from "@/lib/trading-engine/autonomous-fill-reconciler";
import { findTradeOrderLegRole, prepareOcoExitFill } from "@/lib/trading-engine/trade-lifecycle";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { releaseOrderReservation } from "./reservations";

// ─── Helpers ─────────────────────────────────────────

/**
 * Thrown by `_executeFill` when a fill would push the account's cash balance
 * below `reservedCash`. Caught at the engine boundary so the offending order
 * can be marked REJECTED without leaking the raw error to the trading engine
 * pipeline.
 */
export class InsufficientCashAtFillError extends Error {
  constructor(
    public readonly accountId: string,
    public readonly cashDelta: Decimal,
    public readonly currentBalance: Decimal,
    public readonly reservedCash: Decimal,
  ) {
    super(
      `Insufficient cash at fill for account ${accountId}: ` +
        `balance=${currentBalance.toFixed(4)} ` +
        `reserved=${reservedCash.toFixed(4)} ` +
        `delta=${cashDelta.toFixed(4)}`,
    );
    this.name = "InsufficientCashAtFillError";
  }
}

const DEFAULT_MAX_VOLUME_PARTICIPATION_PCT = 2;
/**
 * Default per-share commission when the active profile has no override.
 * The class-level `commissionConfig` (set via `setCommissionConfig`) is the
 * source of truth in production — these defaults only apply if the order
 * monitor hasn't pushed a fresh config yet.
 */
export const DEFAULT_COMMISSION_PER_SHARE = new Decimal("0");
export const DEFAULT_MIN_COMMISSION = new Decimal("0");
const SIMULATED_DECISION_TO_SUBMISSION_LATENCY_MS = 250;

function isBuySide(side: OrderSide): boolean {
  return side === "BUY" || side === "BUY_TO_COVER";
}

/**
 * Apply slippage in basis points to a price.
 * Buys execute at a slightly higher price; sells at a slightly lower price.
 * 1 bps = 0.0001 = 0.01%
 */
function applySlippage(
  price: Decimal,
  side: OrderSide,
  slippageBps: number,
): Decimal {
  const factor = new Decimal(slippageBps).div(10_000);
  return isBuySide(side) ? price.mul(new Decimal(1).add(factor)) : price.mul(new Decimal(1).sub(factor));
}

function getExecutableQuotePrice(quote: Quote, side: OrderSide): Decimal {
  const bid = quote.bidPrice != null ? new Decimal(quote.bidPrice) : null;
  const ask = quote.askPrice != null ? new Decimal(quote.askPrice) : null;
  if (isBuySide(side) && ask?.gt(0)) return ask;
  if (!isBuySide(side) && bid?.gt(0)) return bid;
  return new Decimal(quote.price);
}

function estimateParticipationSlippageBps(qty: Decimal, quote: Quote): number {
  if (!quote.volume || quote.volume <= 0) return 0;
  const estimatedBps = qty.div(quote.volume).mul(100).mul(10);
  return estimatedBps.lt(1) ? 0 : estimatedBps.ceil().toNumber();
}

function volumeConstrainedQty(requestedQty: Decimal, quote: Quote): Decimal {
  if (!quote.volume || quote.volume <= 0) return requestedQty;
  const maxQty = new Decimal(quote.volume)
    .mul(DEFAULT_MAX_VOLUME_PARTICIPATION_PCT)
    .div(100)
    .floor();
  if (maxQty.lte(0)) return new Decimal(0);
  return Decimal.min(requestedQty, maxQty);
}

/**
 * Module-level helpers only used by tests/back-compat fallbacks. The
 * production fill engine reads commission from `SimulatedFillEngine.commissionConfig`
 * (set by the order monitor each poll from the active profile).
 */
function legacyEstimateCommission(qty: Decimal): Decimal {
  if (qty.lte(0)) return new Decimal(0);
  return Decimal.max(DEFAULT_MIN_COMMISSION, qty.mul(DEFAULT_COMMISSION_PER_SHARE)).toDecimalPlaces(4);
}

export type CommissionConfig = {
  /** Per-share rate (e.g. 0.01 = $0.01/share). Combined with min via `max`. */
  perShare: Decimal | string | number;
  /** Minimum commission per fill (e.g. 1.00 = $1 floor). */
  min: Decimal | string | number;
};

function describeFillLatency(submittedAt: Date, filledAt: Date): string {
  const observedLatencyMs = Math.max(0, filledAt.getTime() - submittedAt.getTime());
  return `simulatedLatencyMs=${SIMULATED_DECISION_TO_SUBMISSION_LATENCY_MS}; observedSubmissionToFillLatencyMs=${observedLatencyMs}`;
}

// ─── Fill Engine ─────────────────────────────────────

export class SimulatedFillEngine {
  private readonly haltedSymbols = new Set<string>();

  /**
   * Commission configuration applied to every fill. Updated by the order
   * monitor each poll from the active trading profile's `risk.commissionPerShare`
   * and `risk.commissionMin` fields. Defaults to `0/0` (free) so a freshly
   * constructed engine with no override is commission-free — matches the
   * sandbox account's intent until the monitor pushes a profile-driven config.
   */
  private commissionConfig: { perShare: Decimal; min: Decimal } = {
    perShare: new Decimal(0),
    min: new Decimal(0),
  };

  /**
   * Update the commission configuration. Called by the order monitor each
   * poll from the active profile. Safe to call concurrently from multiple
   * polls — Node.js serializes JS execution between awaits.
   */
  setCommissionConfig(config: CommissionConfig): void {
    this.commissionConfig = {
      perShare: new Decimal(config.perShare),
      min: new Decimal(config.min),
    };
  }

  /** Read-only access for tests / diagnostics. */
  getCommissionConfig(): { perShare: Decimal; min: Decimal } {
    return this.commissionConfig;
  }

  /**
   * Internal commission estimator used by `_executeFill`. Mirrors the prior
   * module-level formula but reads from instance state.
   */
  private estimateCommission(qty: Decimal): Decimal {
    if (qty.lte(0)) return new Decimal(0);
    return Decimal.max(this.commissionConfig.min, qty.mul(this.commissionConfig.perShare)).toDecimalPlaces(4);
  }

  /**
   * Called immediately after a new order is persisted.
   * Transitions PENDING_NEW → ACCEPTED, then:
   *   - MARKET: fill immediately
   *   - Others: transition to OPEN for the background monitor
   */
  async processNewOrder(orderId: string, accountId?: string): Promise<void> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, ...(accountId ? { accountId } : {}) },
      include: { account: true },
    });

    if (!order) {
      console.warn(`[FillEngine] processNewOrder: order ${orderId} not found`);
      return;
    }

    if (order.account.mode !== "SANDBOX") {
      throw new Error(`SimulatedFillEngine called for non-SANDBOX account ${order.accountId}`);
    }

    const unsupportedReason = this._unsupportedOrderReason(order);
    if (unsupportedReason) {
      await this._rejectOrder(order.id, unsupportedReason);
      return;
    }

    // Atomically claim PENDING_NEW so overlapping workers cannot dispatch twice.
    const accepted = await prisma.order.updateMany({
      where: {
        id: orderId,
        ...(accountId ? { accountId } : {}),
        status: "PENDING_NEW",
        account: { mode: "SANDBOX" },
      },
      data: { status: "ACCEPTED", acceptedAt: new Date() },
    });
    if (accepted.count === 0) return;

    if (order.orderType === "MARKET") {
      await this._processMarketOrder(order, order.account);
    } else {
      // LIMIT / STOP / STOP_LIMIT / TRAILING_STOP → open for monitor
      await prisma.order.update({
        where: { id: orderId },
        data: { status: "OPEN" },
      });
      console.log("[FillEngine] Order accepted and opened", {
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        orderType: order.orderType,
        qty: order.qty ? order.qty.toString() : null,
        limitPrice: order.limitPrice ? order.limitPrice.toString() : null,
        stopPrice: order.stopPrice ? order.stopPrice.toString() : null,
      });
    }
  }

  // ── Market fill ────────────────────────────────────

  private async _processMarketOrder(
    order: Order & { account: Account },
    account: Account,
  ): Promise<void> {
    try {
      const quote = await marketDataService.getQuote(order.symbol);
      const executablePrice = getExecutableQuotePrice(quote, order.side);
      const preliminaryPrice = applySlippage(executablePrice, order.side, account.slippageBps).toDecimalPlaces(4);

      const requestedQty = this._resolveQty(order, preliminaryPrice);
      if (!requestedQty) {
        await this._rejectOrder(order.id, "Unable to determine order quantity");
        return;
      }

      const autonomousRole = await findTradeOrderLegRole(order.id);
      const qty = autonomousRole ? requestedQty : volumeConstrainedQty(requestedQty, quote);
      if (qty.lte(0)) {
        await this._rejectOrder(order.id, "No simulated liquidity available for fill");
        return;
      }

      const fillPrice = applySlippage(
        executablePrice,
        order.side,
        account.slippageBps + estimateParticipationSlippageBps(qty, quote),
      ).toDecimalPlaces(4);
      await this._executeFill(order, account, fillPrice, qty, this.estimateCommission(qty));
    } catch (err) {
      console.error("[FillEngine] _processMarketOrder error:", err);
      await this._rejectOrder(order.id, "Failed to fetch market price");
    }
  }

  // ── Core fill transaction ──────────────────────────

  async executeFill(
    order: Order & { account: Account },
    fillPrice: Decimal,
    qty: Decimal,
  ): Promise<void> {
    return this._executeFill(order, order.account, fillPrice, qty, new Decimal(0));
  }

  private async _executeFill(
    order: Order & { account: Account },
    account: Account,
    fillPrice: Decimal,
    qty: Decimal,
    commission: Decimal,
  ): Promise<void> {
    const isBuy = isBuySide(order.side);
    const existingFilledQty = new Decimal(order.filledQty ?? 0);
    const orderQty = order.qty ? new Decimal(order.qty) : existingFilledQty.add(qty);
    const remainingBeforeFill = Decimal.max(new Decimal(0), orderQty.sub(existingFilledQty));
    const autonomousRole = await findTradeOrderLegRole(order.id);
    const requestedFillQty = autonomousRole ? remainingBeforeFill : qty;
    const fillQty = Decimal.min(requestedFillQty, remainingBeforeFill).toDecimalPlaces(8);
    if (fillQty.lte(0)) return;

    const totalFilledQty = existingFilledQty.add(fillQty).toDecimalPlaces(8);
    const fullyFilled = totalFilledQty.gte(orderQty);
    const tradeAmount = fillPrice.mul(fillQty).toDecimalPlaces(4);
    const commissionAmount = commission.toDecimalPlaces(4);
    const now = new Date();

    let fillCommitted = false;
    try {
      fillCommitted = await prisma.$transaction(async (tx) => {
      const ocoPreparation = await prepareOcoExitFill({
        orderId: order.id,
        client: tx as never,
        now,
      });
      if (!ocoPreparation.allowed) return false;

      // ── 0. Atomically claim the order before creating side effects ─────────
      const claimableStatuses: OrderStatus[] = order.status === "PENDING_NEW"
        ? ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"]
        : ["ACCEPTED", "OPEN", "PARTIALLY_FILLED"];
      const claimed = await tx.order.updateMany({
        where: {
          id: order.id,
          status: { in: claimableStatuses },
          account: { mode: "SANDBOX" },
        },
        data: { status: "SUSPENDED" },
      });
      if (claimed.count === 0) return false;

      if (fullyFilled) {
        await releaseOrderReservation(order, tx);
      } else if (isBuy) {
        const releasedCash = Decimal.min(new Decimal(order.reservedCash ?? 0), tradeAmount.add(commissionAmount));
        if (releasedCash.gt(0)) {
          await tx.$executeRaw`
            UPDATE "Account"
            SET "reservedCash" = GREATEST(0, "reservedCash" - ${releasedCash})
            WHERE "id" = ${order.accountId}
          `;
        }
      } else {
        const releasedQty = Decimal.min(new Decimal(order.reservedQty ?? 0), fillQty);
        if (releasedQty.gt(0)) {
          await tx.$executeRaw`
            UPDATE "Position"
            SET "reservedQty" = GREATEST(0, "reservedQty" - ${releasedQty})
            WHERE "accountId" = ${order.accountId}
              AND "symbol" = ${order.symbol}
          `;
        }
      }

      // ── 1. Insert Fill ──────────────────────────────
      await tx.fill.create({
        data: {
          orderId: order.id,
          symbol: order.symbol,
          side: order.side,
          qty: fillQty,
          price: fillPrice,
          commission: commissionAmount,
          filledAt: now,
        },
      });

      // ── 2. Update Order ─────────────────────────────
      const priorAvgPrice = order.filledAvgPrice ? new Decimal(order.filledAvgPrice) : new Decimal(0);
      const weightedAvgPrice = existingFilledQty.gt(0)
        ? priorAvgPrice.mul(existingFilledQty).add(fillPrice.mul(fillQty)).div(totalFilledQty).toDecimalPlaces(4)
        : fillPrice;
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: fullyFilled ? "FILLED" : "PARTIALLY_FILLED",
          filledQty: totalFilledQty,
          filledAvgPrice: weightedAvgPrice,
          filledAt: fullyFilled ? now : null,
          reservedCash: fullyFilled ? new Decimal(0) : isBuy ? Decimal.max(new Decimal(0), new Decimal(order.reservedCash ?? 0).sub(tradeAmount.add(commissionAmount))) : order.reservedCash,
          reservedQty: fullyFilled ? new Decimal(0) : isBuy ? order.reservedQty : Decimal.max(new Decimal(0), new Decimal(order.reservedQty ?? 0).sub(fillQty)),
          statusMessage: order.statusMessage?.startsWith("momentum_exit:")
            ? order.statusMessage
            : describeFillLatency(order.submittedAt, now),
        },
      });

      // ── 3. Upsert Position (FIFO cost basis) ────────
      const existing = await tx.position.findUnique({
        where: {
          accountId_symbol: { accountId: account.id, symbol: order.symbol },
        },
      });

      if (isBuy) {
        if (existing) {
          const newQty = new Decimal(existing.quantity).add(fillQty);
          const newTotalCost = new Decimal(existing.totalCost).add(tradeAmount);
          const newAvgCost = newTotalCost.div(newQty).toDecimalPlaces(4);
          await tx.position.update({
            where: { id: existing.id },
            data: {
              quantity: newQty,
              averageCost: newAvgCost,
              totalCost: newTotalCost.toDecimalPlaces(4),
            },
          });
        } else {
          await tx.position.create({
            data: {
              accountId: account.id,
              symbol: order.symbol,
              quantity: fillQty,
              averageCost: fillPrice,
              totalCost: tradeAmount,
            },
          });
        }
      } else {
        // SELL / SELL_SHORT — use average cost for realized P&L
        if (existing && new Decimal(existing.quantity).gte(fillQty)) {
          const avgCost = new Decimal(existing.averageCost);
          const realizedPnl = fillPrice
            .sub(avgCost)
            .mul(fillQty)
            .toDecimalPlaces(4);
          const newQty = new Decimal(existing.quantity).sub(fillQty);

          if (newQty.lte(0)) {
            await tx.position.delete({ where: { id: existing.id } });
          } else {
            const newTotalCost = avgCost.mul(newQty).toDecimalPlaces(4);
            await tx.position.update({
              where: { id: existing.id },
              data: {
                quantity: newQty,
                totalCost: newTotalCost,
                realizedPnl: new Decimal(existing.realizedPnl)
                  .add(realizedPnl)
                  .toDecimalPlaces(4),
              },
            });
          }
        }
        // If no position (short selling), we still proceed — position will be created
        // with negative quantity in a future iteration; skip for now.
      }

      // ── 4. Update Account.cashBalance with atomic safety guard ──────
      const cashDelta = isBuy ? tradeAmount.add(commissionAmount).neg() : tradeAmount.sub(commissionAmount);

      // Atomically apply the cash delta only if the resulting balance would
      // not drop below the currently reserved cash for other open orders.
      // This is the last line of defense against negative cash balances when
      // an order was submitted without an upfront reservation — e.g. a MARKET
      // BUY placed while the quote cache was empty, or an order that
      // bypassed the orders route via the autonomous paper engine.
      const cashUpdateResult = await tx.$executeRaw`
        UPDATE "Account"
        SET "cashBalance" = "cashBalance" + ${cashDelta}
        WHERE "id" = ${account.id}
          AND ("cashBalance" + ${cashDelta}) >= "reservedCash"
      `;

      if (Number(cashUpdateResult) === 0) {
        throw new InsufficientCashAtFillError(
          account.id,
          cashDelta.toDecimalPlaces(4),
          new Decimal(account.cashBalance).toDecimalPlaces(4),
          new Decimal(account.reservedCash ?? 0).toDecimalPlaces(4),
        );
      }

      const updatedAccount = await tx.account.findUniqueOrThrow({
        where: { id: account.id },
        select: { cashBalance: true },
      });
      const newCashBalance = new Decimal(
        updatedAccount.cashBalance,
      ).toDecimalPlaces(4);

      // ── 5. Insert Transaction (cash ledger) ─────────
      await tx.transaction.create({
        data: {
          accountId: account.id,
          orderId: order.id,
          type: isBuy ? "BUY" : "SELL",
          symbol: order.symbol,
          qty: fillQty,
          price: fillPrice,
          amount: cashDelta,
          balance: newCashBalance,
          description: `${isBuy ? "Bought" : "Sold"} ${fillQty.toFixed(4).replace(/\.?0+$/, "")} ${order.symbol} @ $${fillPrice.toFixed(2)}${commissionAmount.gt(0) ? `; commission $${commissionAmount.toFixed(2)}` : ""}`,
          occurredAt: now,
        },
      });

      // ── 6. Insert EquitySnapshot ────────────────────
      const positions = await tx.position.findMany({
        where: { accountId: account.id },
      });

      // Approximate market value using averageCost as a proxy
      // (currentPrice is updated lazily by the market data poller)
      const marketValue = positions.reduce((sum, p) => {
        const price = p.currentPrice ?? p.averageCost;
        return sum.add(new Decimal(price).mul(p.quantity));
      }, new Decimal(0));

      const equity = newCashBalance.add(marketValue).toDecimalPlaces(4);

      await tx.equitySnapshot.create({
        data: {
          accountId: account.id,
          equity,
          cash: newCashBalance,
          marketValue: marketValue.toDecimalPlaces(4),
          snapshotAt: now,
        },
      });
      return true;
    });
    } catch (err) {
      if (err instanceof InsufficientCashAtFillError) {
        console.warn("[FillEngine] Fill rejected: insufficient cash", {
          orderId: order.id,
          symbol: order.symbol,
          side: order.side,
          accountId: err.accountId,
          currentBalance: err.currentBalance.toFixed(4),
          reservedCash: err.reservedCash.toFixed(4),
          cashDelta: err.cashDelta.toFixed(4),
        });
        await this._rejectOrder(order.id, err.message);
        return;
      }
      throw err;
    }

    if (fillCommitted) {
      console.log("[FillEngine] Order filled", {
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        orderType: order.orderType,
        qty: fillQty.toFixed(8),
        price: fillPrice.toFixed(4),
        fullyFilled,
        commission: commissionAmount.toFixed(4),
      });
      try {
        await reconcileAutonomousPaperFills({ accountId: account.id, orderId: order.id });
      } catch (error) {
        console.error(`[FillEngine] Fill ${order.id} committed but lifecycle reconciliation failed:`, error);
      }
    }
  }

  // ── Pending order monitor ──────────────────────────

  /**
   * Checks all OPEN limit/stop orders and fills those whose
   * conditions are met based on the current QuoteCache.
   * Called by the order monitor every 5 seconds.
   */
  async processPendingOrders(accountId?: string): Promise<void> {
    const openOrders = await prisma.order.findMany({
      where: {
        ...(accountId ? { accountId } : {}),
        status: { in: ["OPEN", "ACCEPTED", "PARTIALLY_FILLED"] },
        orderType: { in: ["MARKET", "LIMIT", "STOP", "STOP_LIMIT", "TRAILING_STOP"] },
        account: { mode: "SANDBOX" },
      },
      include: { account: true },
    });

    if (openOrders.length === 0) return;

    const symbols = [...new Set(openOrders.map((o) => o.symbol))];
    const quotes = await marketDataService.getQuotes(symbols);
    const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));

    for (const order of openOrders) {
      const unsupportedReason = this._unsupportedOrderReason(order);
      if (unsupportedReason) {
        await this._rejectOrder(order.id, unsupportedReason);
        continue;
      }

      const quote = quoteMap.get(order.symbol);
      if (!quote) continue;
      if (quote.marketState === "HALTED") {
        if (!this.haltedSymbols.has(order.symbol)) {
          console.warn("[FillEngine] Trading halt detected; leaving pending orders unchanged", {
            symbol: order.symbol,
            accountId: order.accountId,
          });
          this.haltedSymbols.add(order.symbol);
        }
        continue;
      }
      this.haltedSymbols.delete(order.symbol);

      const fillPrice = this._checkFillCondition(order, quote);
      if (fillPrice === null) continue;

      const requestedQty = this._resolveQty(order, fillPrice);
      if (!requestedQty) continue;

      const autonomousRole = await findTradeOrderLegRole(order.id);
      const qty = autonomousRole ? requestedQty : volumeConstrainedQty(requestedQty, quote);
      if (qty.lte(0)) continue;
      const realisticFillPrice = this._applyPendingOrderRealism(order, order.account, quote, fillPrice, qty);

      try {
        await this._executeFill(
          order as Order & { account: Account },
          order.account,
          realisticFillPrice,
          qty,
          this.estimateCommission(qty),
        );
      } catch (err) {
        console.error(`[FillEngine] Failed to fill order ${order.id}:`, err);
      }
    }
  }

  /** Cancels stale autonomous entry orders only when they have no fills. */
  async timeoutUnfilledEntryOrders(input: {
    accountId?: string;
    now?: Date;
    timeoutMs?: number;
  } = {}): Promise<number> {
    const now = input.now ?? new Date();
    const cutoff = new Date(now.getTime() - (input.timeoutMs ?? 10_000));
    const orders = await prisma.order.findMany({
      where: {
        ...(input.accountId ? { accountId: input.accountId } : {}),
        side: "BUY",
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN"] },
        filledQty: new Decimal(0),
        submittedAt: { lte: cutoff },
        account: { mode: "SANDBOX" },
      },
    });

    let canceledCount = 0;
    for (const order of orders) {
      if (await findTradeOrderLegRole(order.id) !== "ENTRY") continue;
      const canceled = await prisma.$transaction(async (tx) => {
        const result = await tx.order.updateMany({
          where: {
            id: order.id,
            ...(input.accountId ? { accountId: input.accountId } : {}),
            status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN"] },
            filledQty: new Decimal(0),
          },
          data: { status: "CANCELED", canceledAt: now },
        });
        if (result.count !== 1) return false;
        await releaseOrderReservation(order, tx);
        return true;
      });
      if (canceled) canceledCount += 1;
    }
    return canceledCount;
  }

  /**
   * Expires DAY orders that are still open after the XTSE session close.
   * Called by the order monitor.
   */
  async expireDayOrders(accountId?: string): Promise<void> {
    const now = new Date();

    if (isXtseDayOrderExpiryTime({ now: () => now })) {
      const expirableOrders = await prisma.order.findMany({
        where: {
          ...(accountId ? { accountId } : {}),
          status: { in: ["OPEN", "ACCEPTED", "PENDING_NEW"] },
          timeInForce: "DAY",
          account: { mode: "SANDBOX" },
        },
      });

      const result = await prisma.$transaction(async (tx) => {
        let expiredCount = 0;
        for (const order of expirableOrders) {
          const expired = await tx.order.updateMany({
            where: {
              id: order.id,
              ...(accountId ? { accountId } : {}),
              status: { in: ["OPEN", "ACCEPTED", "PENDING_NEW"] },
              account: { mode: "SANDBOX" },
            },
            data: {
              status: "DONE_FOR_DAY",
              canceledAt: now,
            },
          });
          if (expired.count === 1) {
            await releaseOrderReservation(order, tx);
            expiredCount += 1;
          }
        }
        return { count: expiredCount };
      });

      if (result.count > 0) {
        console.log(
          `[FillEngine] Expired ${result.count} DAY orders at market close`,
        );
        for (const order of expirableOrders) {
          console.log("[FillEngine] Order expired (DONE_FOR_DAY)", {
            orderId: order.id,
            symbol: order.symbol,
            side: order.side,
            orderType: order.orderType,
            qty: order.qty ? order.qty.toString() : null,
            limitPrice: order.limitPrice ? order.limitPrice.toString() : null,
            stopPrice: order.stopPrice ? order.stopPrice.toString() : null,
          });
        }
      }
    }
  }

  // ── Private helpers ────────────────────────────────

  /** Returns the fill price if order conditions are satisfied, else null. */
  private _checkFillCondition(
    order: Order,
    quote: Quote,
  ): Decimal | null {
    const isBuy = isBuySide(order.side);
    const executablePrice = getExecutableQuotePrice(quote, order.side);

    if (order.orderType === "MARKET") {
      return executablePrice;
    }

    if (order.orderType === "LIMIT") {
      if (!order.limitPrice) return null;
      const limit = new Decimal(order.limitPrice);
      if (isBuy && executablePrice.lte(limit)) return limit;
      if (!isBuy && executablePrice.gte(limit)) return limit;
    } else if (order.orderType === "STOP") {
      if (!order.stopPrice) return null;
      const stop = new Decimal(order.stopPrice);
      if (isBuy && executablePrice.gte(stop)) return executablePrice;
      if (!isBuy && executablePrice.lte(stop)) return executablePrice;
    } else if (order.orderType === "STOP_LIMIT") {
      if (!order.stopPrice || !order.limitPrice) return null;
      const stop = new Decimal(order.stopPrice);
      const limit = new Decimal(order.limitPrice);
      if (isBuy && executablePrice.gte(stop) && executablePrice.lte(limit)) return limit;
      if (!isBuy && executablePrice.lte(stop) && executablePrice.gte(limit)) return limit;
    }

    return null;
  }

  private _applyPendingOrderRealism(order: Order, account: Account, quote: Quote, triggeredPrice: Decimal, qty: Decimal): Decimal {
    const slippageBps = account.slippageBps + estimateParticipationSlippageBps(qty, quote);
    if (order.orderType === "STOP") {
      return applySlippage(getExecutableQuotePrice(quote, order.side), order.side, slippageBps).toDecimalPlaces(4);
    }

    const slippedPrice = applySlippage(triggeredPrice, order.side, slippageBps);
    if ((order.orderType === "LIMIT" || order.orderType === "STOP_LIMIT") && order.limitPrice) {
      const limit = new Decimal(order.limitPrice);
      return (isBuySide(order.side) ? Decimal.min(slippedPrice, limit) : Decimal.max(slippedPrice, limit)).toDecimalPlaces(4);
    }

    return slippedPrice.toDecimalPlaces(4);
  }

  private _unsupportedOrderReason(order: Order): string | null {
    if (order.extendedHours) return "Sandbox fill engine does not support extended-hours orders";
    if (order.timeInForce === "IOC" || order.timeInForce === "FOK") {
      return `Sandbox fill engine does not support ${order.timeInForce} orders`;
    }
    if (order.orderType === "TRAILING_STOP") {
      return "Sandbox fill engine does not support trailing stop orders";
    }
    return null;
  }

  /** Resolves order quantity, handling notional orders. */
  private _resolveQty(order: Order, fillPrice: Decimal): Decimal | null {
    if (order.qty) return new Decimal(order.qty);
    if (order.notional) {
      return new Decimal(order.notional).div(fillPrice).toDecimalPlaces(8);
    }
    return null;
  }

  private async _rejectOrder(orderId: string, reason: string): Promise<void> {
    console.log("[FillEngine] Order rejected", { orderId, reason });
    await prisma.order.update({
      where: { id: orderId },
      data: { status: "REJECTED", statusMessage: reason },
    });
  }
}

export const fillEngine = new SimulatedFillEngine();
