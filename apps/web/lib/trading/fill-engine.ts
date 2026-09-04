// ─────────────────────────────────────────────────────
// SimulatedFillEngine
//
// Handles the full order lifecycle for sandbox accounts:
//   MARKET  → fills immediately at current price ± slippage
//   LIMIT   → queued; filled by order monitor when price conditions met
//   STOP    → queued; triggered when price crosses stop level
//   DAY     → expired by order monitor at/after 4 PM ET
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
import { marketDataService } from "@/lib/market-data/market-data-service";
import { releaseOrderReservation } from "./reservations";

// ─── Helpers ─────────────────────────────────────────

function isBuySide(side: OrderSide): boolean {
  return side === "BUY" || side === "BUY_TO_COVER";
}

/**
 * Apply slippage in basis points to a price.
 * Buys execute at a slightly higher price; sells at a slightly lower price.
 * 1 bps = 0.0001 = 0.01%
 */
function applySlippage(
  price: number,
  side: OrderSide,
  slippageBps: number,
): number {
  const factor = slippageBps / 10_000;
  return isBuySide(side) ? price * (1 + factor) : price * (1 - factor);
}

// ─── Fill Engine ─────────────────────────────────────

export class SimulatedFillEngine {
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
    }
  }

  // ── Market fill ────────────────────────────────────

  private async _processMarketOrder(
    order: Order & { account: Account },
    account: Account,
  ): Promise<void> {
    try {
      const quote = await marketDataService.getQuote(order.symbol);
      const rawPrice = quote.price;
      const fillPrice = new Decimal(
        applySlippage(rawPrice, order.side, account.slippageBps),
      ).toDecimalPlaces(4);

      const qty = this._resolveQty(order, fillPrice);
      if (!qty) {
        await this._rejectOrder(order.id, "Unable to determine order quantity");
        return;
      }

      await this._executeFill(order, account, fillPrice, qty);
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
    return this._executeFill(order, order.account, fillPrice, qty);
  }

  private async _executeFill(
    order: Order & { account: Account },
    account: Account,
    fillPrice: Decimal,
    qty: Decimal,
  ): Promise<void> {
    const isBuy = isBuySide(order.side);
    const tradeAmount = fillPrice.mul(qty).toDecimalPlaces(4);
    const now = new Date();

    await prisma.$transaction(async (tx) => {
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
      if (claimed.count === 0) return;

      await releaseOrderReservation(order, tx);

      // ── 1. Insert Fill ──────────────────────────────
      await tx.fill.create({
        data: {
          orderId: order.id,
          symbol: order.symbol,
          side: order.side,
          qty,
          price: fillPrice,
          commission: new Decimal(0),
          filledAt: now,
        },
      });

      // ── 2. Update Order ─────────────────────────────
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: "FILLED",
          filledQty: qty,
          filledAvgPrice: fillPrice,
          filledAt: now,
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
          const newQty = new Decimal(existing.quantity).add(qty);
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
              quantity: qty,
              averageCost: fillPrice,
              totalCost: tradeAmount,
            },
          });
        }
      } else {
        // SELL / SELL_SHORT — use average cost for realized P&L
        if (existing && new Decimal(existing.quantity).gte(qty)) {
          const avgCost = new Decimal(existing.averageCost);
          const realizedPnl = fillPrice
            .sub(avgCost)
            .mul(qty)
            .toDecimalPlaces(4);
          const newQty = new Decimal(existing.quantity).sub(qty);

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

      // ── 4. Update Account.cashBalance ───────────────
      const cashDelta = isBuy ? tradeAmount.neg() : tradeAmount;
      const updatedAccount = await tx.account.update({
        where: { id: account.id },
        data: { cashBalance: { increment: cashDelta } },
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
          qty,
          price: fillPrice,
          amount: cashDelta,
          balance: newCashBalance,
          description: `${isBuy ? "Bought" : "Sold"} ${qty.toFixed(4).replace(/\.?0+$/, "")} ${order.symbol} @ $${fillPrice.toFixed(2)}`,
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
    });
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
        status: { in: ["OPEN", "ACCEPTED"] },
        orderType: { in: ["LIMIT", "STOP", "STOP_LIMIT", "TRAILING_STOP"] },
        account: { mode: "SANDBOX" },
      },
      include: { account: true },
    });

    if (openOrders.length === 0) return;

    const symbols = [...new Set(openOrders.map((o) => o.symbol))];
    const quotes = await marketDataService.getQuotes(symbols);
    const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));

    for (const order of openOrders) {
      const quote = quoteMap.get(order.symbol);
      if (!quote) continue;

      const fillPrice = this._checkFillCondition(order, quote.price);
      if (fillPrice === null) continue;

      const qty = this._resolveQty(order, fillPrice);
      if (!qty) continue;

      try {
        await this._executeFill(
          order as Order & { account: Account },
          order.account,
          fillPrice,
          qty,
        );
      } catch (err) {
        console.error(`[FillEngine] Failed to fill order ${order.id}:`, err);
      }
    }
  }

  /**
   * Expires DAY orders that are still open after 4:00 PM ET.
   * Called by the order monitor.
   */
  async expireDayOrders(accountId?: string): Promise<void> {
    const now = new Date();
    // Convert to ET
    const etStr = now.toLocaleString("en-US", { timeZone: "America/New_York" });
    const etNow = new Date(etStr);

    if (etNow.getHours() >= 16) {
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
      }
    }
  }

  // ── Private helpers ────────────────────────────────

  /** Returns the fill price if order conditions are satisfied, else null. */
  private _checkFillCondition(
    order: Order,
    currentPrice: number,
  ): Decimal | null {
    const isBuy = isBuySide(order.side);

    if (order.orderType === "LIMIT") {
      if (!order.limitPrice) return null;
      const limit = Number(order.limitPrice);
      if (isBuy && currentPrice <= limit) return new Decimal(limit);
      if (!isBuy && currentPrice >= limit) return new Decimal(limit);
    } else if (order.orderType === "STOP") {
      if (!order.stopPrice) return null;
      const stop = Number(order.stopPrice);
      if (isBuy && currentPrice >= stop) return new Decimal(currentPrice);
      if (!isBuy && currentPrice <= stop) return new Decimal(currentPrice);
    } else if (order.orderType === "STOP_LIMIT") {
      if (!order.stopPrice || !order.limitPrice) return null;
      const stop = Number(order.stopPrice);
      const limit = Number(order.limitPrice);
      // Buy stop-limit: stop triggered when price >= stop, fill at limit (if still reachable)
      if (isBuy && currentPrice >= stop && currentPrice <= limit)
        return new Decimal(limit);
      // Sell stop-limit: stop triggered when price <= stop, fill at limit (if still reachable)
      if (!isBuy && currentPrice <= stop && currentPrice >= limit)
        return new Decimal(limit);
    } else if (order.orderType === "TRAILING_STOP") {
      // Simple trailing stop: treat trailPrice as an absolute stop floor/ceiling
      const trailStop = order.trailPrice ? Number(order.trailPrice) : null;
      if (trailStop !== null) {
        if (isBuy && currentPrice >= trailStop)
          return new Decimal(currentPrice);
        if (!isBuy && currentPrice <= trailStop)
          return new Decimal(currentPrice);
      }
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
    await prisma.order.update({
      where: { id: orderId },
      data: { status: "REJECTED", statusMessage: reason },
    });
  }
}

export const fillEngine = new SimulatedFillEngine();
