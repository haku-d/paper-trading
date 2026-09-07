import type { Account, Order } from "@prisma/client";
import { prisma } from "@/lib/db";
import { snapTradeService, type LiveOrderInput } from "@/lib/services/snaptrade";

type OrderType = "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT";
type TimeInForce = "DAY" | "GTC" | "IOC" | "FOK";

function mapOrderType(t: OrderType): "Market" | "Limit" | "Stop" | "StopLimit" {
  switch (t) {
    case "MARKET": return "Market";
    case "LIMIT": return "Limit";
    case "STOP": return "Stop";
    case "STOP_LIMIT": return "StopLimit";
    default: return "Market";
  }
}

function mapTIF(tif: TimeInForce): "Day" | "GTC" {
  return tif === "GTC" ? "GTC" : "Day";
}

export class LiveOrderEngine {
  /**
   * Called immediately after a new LIVE order is persisted.
   * Transitions PENDING_NEW → ACCEPTED, then submits to SnapTrade.
   */
  async processNewOrder(orderId: string, accountId?: string): Promise<void> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, ...(accountId ? { accountId } : {}) },
      include: { account: true },
    });
    if (!order) return;

    if (order.account.mode !== "LIVE") {
      throw new Error(`LiveOrderEngine called for non-LIVE account ${order.accountId}`);
    }
    if (!order.account.externalAcctId) {
      await this._markRejected(orderId, "Live account not linked to SnapTrade");
      return;
    }

    const accepted = await prisma.order.updateMany({
      where: {
        id: orderId,
        ...(accountId ? { accountId } : {}),
        status: "PENDING_NEW",
        account: { mode: "LIVE" },
      },
      data: { status: "ACCEPTED", acceptedAt: new Date() },
    });
    if (accepted.count === 0) return;

    try {
      const input: LiveOrderInput = {
        symbol: order.symbol,
        side: order.side === "BUY" || order.side === "BUY_TO_COVER" ? "BUY" : "SELL",
        orderType: mapOrderType(order.orderType as OrderType),
        timeInForce: mapTIF(order.timeInForce as TimeInForce),
        qty: order.qty ? Number(order.qty) : undefined,
        limitPrice: order.limitPrice ? Number(order.limitPrice) : undefined,
        stopPrice: order.stopPrice ? Number(order.stopPrice) : undefined,
      };

      const result = await snapTradeService.placeOrder(
        order.account.userId,
        { id: order.account.id, externalAcctId: order.account.externalAcctId },
        input,
      );

      await prisma.order.update({
        where: { id: orderId },
        data: {
          externalOrderId: result.brokerage_order_id || null,
          providerTradeId: result.provider_trade_id || null,
          status: "OPEN", // brokerage-confirmed; webhook will update to FILLED
        } as never,
      });
    } catch (err) {
      console.error("[LiveOrderEngine] placeOrder error:", err);
      await this._markSubmissionOutcomeUnknown(orderId, (err as Error).message ?? "SnapTrade error");
    }
  }

  async cancelOrder(orderId: string): Promise<void> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { account: true },
    });
    if (!order?.externalOrderId || !order.account.externalAcctId) {
      throw new Error("Cannot cancel: missing externalOrderId or externalAcctId");
    }

    await snapTradeService.cancelOrder(
      order.account.userId,
      order.account.externalAcctId,
      order.externalOrderId,
    );

    await prisma.order.update({
      where: { id: orderId },
      data: { status: "CANCELED", canceledAt: new Date() },
    });
  }

  private async _markRejected(orderId: string, reason: string) {
    await prisma.order.update({
      where: { id: orderId },
      data: { status: "REJECTED", statusMessage: reason },
    });
  }

  private async _markSubmissionOutcomeUnknown(orderId: string, reason: string) {
    await prisma.order.update({
      where: { id: orderId },
      data: {
        status: "SUSPENDED",
        statusMessage: `Live submission outcome unknown; reconcile before retry: ${reason}`,
      },
    });
  }
}

export const liveOrderEngine = new LiveOrderEngine();
