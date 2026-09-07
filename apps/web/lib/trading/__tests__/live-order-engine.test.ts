import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

vi.mock("@/lib/db", () => ({
  prisma: {
    order: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/services/snaptrade", () => ({
  snapTradeService: {
    placeOrder: vi.fn(),
    cancelOrder: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { snapTradeService } from "@/lib/services/snaptrade";
import { LiveOrderEngine } from "@/lib/trading/live-order-engine";

const prismaMock = prisma as unknown as {
  order: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};
const snapTradeMock = snapTradeService as unknown as {
  placeOrder: ReturnType<typeof vi.fn>;
};

function makeLiveOrder(overrides = {}) {
  return {
    id: "order-1",
    accountId: "live-acct",
    symbol: "AAPL",
    side: "BUY",
    orderType: "MARKET",
    timeInForce: "DAY",
    qty: new Decimal("1"),
    limitPrice: null,
    stopPrice: null,
    status: "PENDING_NEW",
    account: {
      id: "live-acct",
      userId: "user-1",
      mode: "LIVE",
      externalAcctId: "external-acct-1",
    },
    ...overrides,
  };
}

describe("LiveOrderEngine", () => {
  let engine: LiveOrderEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new LiveOrderEngine();
    prismaMock.order.updateMany.mockResolvedValue({ count: 1 });
    snapTradeMock.placeOrder.mockResolvedValue({
      brokerage_order_id: "broker-order-1",
      status: "submitted",
      provider_trade_id: "trade-1",
    });
  });

  it("atomically claims a live PENDING_NEW order before submitting to SnapTrade", async () => {
    prismaMock.order.findFirst.mockResolvedValue(makeLiveOrder());

    await engine.processNewOrder("order-1");

    expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: "order-1",
        status: "PENDING_NEW",
        account: { mode: "LIVE" },
      },
      data: { status: "ACCEPTED", acceptedAt: expect.any(Date) },
    });
    expect(snapTradeMock.placeOrder).toHaveBeenCalledOnce();
    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: "order-1" },
      data: { externalOrderId: "broker-order-1", providerTradeId: "trade-1", status: "OPEN" },
    });
  });

  it("does not submit to SnapTrade when another worker already claimed the order", async () => {
    prismaMock.order.findFirst.mockResolvedValue(makeLiveOrder());
    prismaMock.order.updateMany.mockResolvedValue({ count: 0 });

    await engine.processNewOrder("order-1");

    expect(snapTradeMock.placeOrder).not.toHaveBeenCalled();
    expect(prismaMock.order.update).not.toHaveBeenCalled();
  });

  it("fails closed when called for a sandbox order", async () => {
    prismaMock.order.findFirst.mockResolvedValue(
      makeLiveOrder({ account: { mode: "SANDBOX" }, accountId: "sandbox-acct" }),
    );

    await expect(engine.processNewOrder("order-1")).rejects.toThrow(
      "LiveOrderEngine called for non-LIVE account sandbox-acct",
    );
    expect(snapTradeMock.placeOrder).not.toHaveBeenCalled();
  });

  it("constrains live order lookup and claim to the selected account profile", async () => {
    prismaMock.order.findFirst.mockResolvedValue(makeLiveOrder());

    await engine.processNewOrder("order-1", "live-acct");

    expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
      where: { id: "order-1", accountId: "live-acct" },
      include: { account: true },
    });
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: "order-1",
        accountId: "live-acct",
        status: "PENDING_NEW",
        account: { mode: "LIVE" },
      },
      data: { status: "ACCEPTED", acceptedAt: expect.any(Date) },
    });
  });

  it("suspends claimed live orders when brokerage submission outcome is unknown", async () => {
    prismaMock.order.findFirst.mockResolvedValue(makeLiveOrder());
    snapTradeMock.placeOrder.mockRejectedValue(new Error("network timeout"));

    await engine.processNewOrder("order-1");

    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: "order-1" },
      data: {
        status: "SUSPENDED",
        statusMessage: "Live submission outcome unknown; reconcile before retry: network timeout",
      },
    });
  });
});
