import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tradeEpisodeFindMany: vi.fn(),
  orderUpdateMany: vi.fn(),
  orderUpsert: vi.fn(),
  tradeOrderLegUpsert: vi.fn(),
  positionFindUnique: vi.fn(),
  getQuotes: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tradeEpisode: { findMany: mocks.tradeEpisodeFindMany },
    order: { updateMany: mocks.orderUpdateMany, upsert: mocks.orderUpsert },
    tradeOrderLeg: { upsert: mocks.tradeOrderLegUpsert },
    position: { findUnique: mocks.positionFindUnique },
  },
}));
vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getQuotes: mocks.getQuotes },
}));

import { runMomentumStopProtection } from "@/lib/trading-engine/momentum-exit-manager";

const now = new Date("2026-10-15T15:00:00.000Z");
const episode = {
  id: "trade-1",
  accountId: "acct-1",
  symbol: "SHOP.TO",
  planId: "plan-1",
  plan: { protectiveStop: { stopPrice: "9.5000" } },
  orderLegs: [
    { role: "ENTRY", order: { filledAvgPrice: "10.0000" } },
    { role: "PROTECTIVE_STOP", order: { id: "stop-order-1", stopPrice: "9.5000", status: "OPEN" } },
  ],
};
const quote = (overrides: Record<string, unknown> = {}) => ({
  symbol: "SHOP.TO",
  price: 10.75,
  bidPrice: 10.75,
  marketState: "REGULAR",
  updatedAt: now,
  ...overrides,
});

describe("runMomentumStopProtection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tradeEpisodeFindMany.mockResolvedValue([episode]);
    mocks.orderUpdateMany.mockResolvedValue({ count: 1 });
    mocks.orderUpsert.mockResolvedValue({ id: "spike-exit-order-1" });
    mocks.tradeOrderLegUpsert.mockResolvedValue({ id: "spike-exit-leg-1" });
    mocks.positionFindUnique.mockResolvedValue({ quantity: "10", reservedQty: "0" });
    mocks.getQuotes.mockResolvedValue([quote()]);
  });

  it("moves an open protective stop to +0.5R after the bid reaches +1.5R", async () => {
    await expect(runMomentumStopProtection({ accountId: "acct-1", now })).resolves.toBe(1);

    expect(mocks.orderUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "stop-order-1",
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
        stopPrice: { lt: expect.anything() },
      }),
      data: expect.objectContaining({ stopPrice: "10.2500" }),
    }));
  });

  it("does not update protection from a stale quote", async () => {
    mocks.getQuotes.mockResolvedValue([quote({ updatedAt: new Date(now.getTime() - 5_001) })]);

    await expect(runMomentumStopProtection({ accountId: "acct-1", now })).resolves.toBe(0);

    expect(mocks.orderUpdateMany).not.toHaveBeenCalled();
  });

  it("submits one idempotent market exit after a +0.75R bid rise in 60 seconds", async () => {
    const sixtySecondsAgo = new Date(now.getTime() - 60_000);
    mocks.getQuotes
      .mockResolvedValueOnce([quote({ bidPrice: 10.125, updatedAt: sixtySecondsAgo })])
      .mockResolvedValueOnce([quote({ bidPrice: 10.5 })]);

    await runMomentumStopProtection({ accountId: "acct-1", now: sixtySecondsAgo });
    await expect(runMomentumStopProtection({ accountId: "acct-1", now })).resolves.toBe(1);

    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { clientOrderId: "momentum-exit:trade-1:spike_sell" },
      create: expect.objectContaining({
        side: "SELL",
        orderType: "MARKET",
        qty: "10.00000000",
        status: "PENDING_NEW",
        statusMessage: "momentum_exit:spike_sell",
      }),
    }));
    expect(mocks.tradeOrderLegUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tradeId_role: { tradeId: "trade-1", role: "EMERGENCY_EXIT" } },
    }));
  });

  it("leaves protective orders untouched while a symbol is halted", async () => {
    mocks.getQuotes.mockResolvedValue([quote({ marketState: "HALTED" })]);

    await expect(runMomentumStopProtection({ accountId: "acct-1", now })).resolves.toBe(0);

    expect(mocks.orderUpdateMany).not.toHaveBeenCalled();
  });
});
