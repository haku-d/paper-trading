import type { Account, Order } from "@prisma/client";
import { prisma } from "@/lib/db";
import { fillEngine } from "./fill-engine";
import { liveOrderEngine } from "./live-order-engine";

type PendingOrder = Order & { account: Account };

export type OrderDispatchOptions = {
  accountId?: string;
  limit?: number;
};

export class OrderDispatcher {
  async processPendingNewOrders(options: OrderDispatchOptions = {}): Promise<void> {
    const { accountId, limit = 100 } = options;
    const orders = await prisma.order.findMany({
      where: {
        status: "PENDING_NEW",
        ...(accountId ? { accountId } : {}),
        account: { active: true, mode: { in: ["SANDBOX", "LIVE"] } },
      },
      include: { account: true },
      orderBy: { submittedAt: "asc" },
      take: limit,
    });

    for (const order of orders as PendingOrder[]) {
      try {
        if (order.account.mode === "LIVE") {
          await liveOrderEngine.processNewOrder(order.id, accountId);
        } else {
          await fillEngine.processNewOrder(order.id, accountId);
        }
      } catch (err) {
        console.error(`[OrderDispatcher] Failed to process order ${order.id}:`, err);
      }
    }
  }
}

export const orderDispatcher = new OrderDispatcher();
