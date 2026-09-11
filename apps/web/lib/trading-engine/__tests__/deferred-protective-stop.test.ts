import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

const mocks = vi.hoisted(() => ({
  tradeEpisodeFindMany: vi.fn(),
  tradeEpisodeUpdate: vi.fn(),
  tradeOrderLegFindFirst: vi.fn(),
  tradeOrderLegUpdate: vi.fn(),
  tradePlanRecordFindUnique: vi.fn(),
  orderFindUnique: vi.fn(),
  orderUpsert: vi.fn(),
  fillEngineProcessNewOrder: vi.fn(),
  marketDataServiceGetBars: vi.fn(),
  journalOrderEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tradeEpisode: { findMany: mocks.tradeEpisodeFindMany, update: mocks.tradeEpisodeUpdate },
    tradeOrderLeg: { findFirst: mocks.tradeOrderLegFindFirst, update: mocks.tradeOrderLegUpdate },
    tradePlanRecord: { findUnique: mocks.tradePlanRecordFindUnique },
    order: { findUnique: mocks.orderFindUnique, upsert: mocks.orderUpsert },
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: { processNewOrder: mocks.fillEngineProcessNewOrder },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getBars: mocks.marketDataServiceGetBars },
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalOrderEvent: mocks.journalOrderEvent,
}));

import { runDeferredProtectiveStopPlacement } from "@/lib/trading-engine/deferred-protective-stop";
import {
  computeDeferredProtectiveStopPrice,
  nextBarBoundaryClose,
} from "@/lib/trading-engine/deferred-protective-stop-helpers";

const now = new Date("2026-09-08T15:10:00.000Z");

function openEpisode(overrides: Record<string, unknown> = {}) {
  return {
    id: "trade-1",
    accountId: "acct-1",
    planId: "plan-1",
    symbol: "SHOP.TO",
    ...overrides,
  };
}

describe("nextBarBoundaryClose", () => {
  it("returns the next bar boundary for a fill mid-bar", () => {
    expect(nextBarBoundaryClose(new Date("2026-09-08T18:00:27.382Z"), 5).toISOString()).toBe("2026-09-08T18:05:00.000Z");
  });

  it("advances a full interval when the fill lands exactly on a bar boundary", () => {
    expect(nextBarBoundaryClose(new Date("2026-09-08T18:00:00.000Z"), 5).toISOString()).toBe("2026-09-08T18:05:00.000Z");
  });

  it("respects the bar interval", () => {
    expect(nextBarBoundaryClose(new Date("2026-09-08T18:00:00.000Z"), 15).toISOString()).toBe("2026-09-08T18:15:00.000Z");
  });

  it("returns the fill timestamp unchanged when the interval is invalid", () => {
    expect(nextBarBoundaryClose(new Date("2026-09-08T18:00:00.000Z"), 0).toISOString()).toBe("2026-09-08T18:00:00.000Z");
  });
});

describe("computeDeferredProtectiveStopPrice", () => {
  it("anchors the stop to the entry bar close and preserves risk distance", () => {
    // Entry @ 10.00, planned stop @ 9.80 (risk = 0.20), bar close @ 10.20.
    // New stop = 10.20 - 0.20 = 10.00.
    expect(
      computeDeferredProtectiveStopPrice({
        entryLimitPrice: "10.00",
        plannedStopPrice: "9.80",
        entryBarClose: "10.20",
        tickSize: "0.01",
      }).toFixed(4),
    ).toBe("10.0000");
  });

  it("falls back to planned stop when bar close is missing", () => {
    expect(
      computeDeferredProtectiveStopPrice({
        entryLimitPrice: "10.00",
        plannedStopPrice: "9.80",
        entryBarClose: null,
        tickSize: "0.01",
      }).toFixed(4),
    ).toBe("9.8000");
  });

  it("never widens beyond the planned stop", () => {
    // Entry @ 10.00, planned stop @ 9.80, bar close @ 9.85 (lower than entry).
    // New stop = 9.85 - 0.20 = 9.65, but we cap at planned = 9.80.
    expect(
      computeDeferredProtectiveStopPrice({
        entryLimitPrice: "10.00",
        plannedStopPrice: "9.80",
        entryBarClose: "9.85",
        tickSize: "0.01",
      }).toFixed(4),
    ).toBe("9.8000");
  });
});

describe("runDeferredProtectiveStopPlacement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tradeEpisodeFindMany.mockResolvedValue([]);
    mocks.tradeEpisodeUpdate.mockResolvedValue({ id: "trade-1" });
    mocks.tradeOrderLegFindFirst.mockImplementation(async ({ where }) => {
      if (where.role === "PROTECTIVE_STOP") return { id: "leg-stop", intendedQty: new Decimal("3") };
      if (where.role === "ENTRY") return { order: { filledAvgPrice: new Decimal("60.13") } };
      return null;
    });
    mocks.tradeOrderLegUpdate.mockResolvedValue({ id: "leg-stop" });
    mocks.tradePlanRecordFindUnique.mockResolvedValue({
      protectiveStop: { stopPrice: "60.08", side: "SELL", orderType: "STOP", timeInForce: "DAY" },
      account: { userId: "user-1" },
    });
    mocks.orderFindUnique.mockResolvedValue(null);
    mocks.orderUpsert.mockResolvedValue({ id: "stop-order-1" });
    mocks.fillEngineProcessNewOrder.mockResolvedValue(undefined);
    mocks.marketDataServiceGetBars.mockResolvedValue({
      bars: [
        { time: 1_700_000_000, open: 60.0, high: 60.2, low: 59.95, close: 60.20, volume: 1000 },
      ],
      meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval: "5m", range: "1d" },
    });
    mocks.journalOrderEvent.mockResolvedValue({ id: "journal-1" });
  });

  it("returns zero counts when no episodes are pending placement", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([]);
    const result = await runDeferredProtectiveStopPlacement({ now });
    expect(result).toEqual({ placedCount: 0, tradeIds: [], fallbackCount: 0 });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("places the deferred stop at entry_bar_close minus risk distance", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    // bar close 60.20 - risk 0.05 = 60.15 (tighter than planned 60.08 because entry bar was strong).
    // But we cap at planned = 60.08 because entryFillPrice (60.13) - plannedStopPrice (60.08) = 0.05 risk,
    // and 60.20 - 0.05 = 60.15, max with planned 60.08 → 60.15.
    const result = await runDeferredProtectiveStopPlacement({ now });

    expect(result.placedCount).toBe(1);
    expect(result.tradeIds).toEqual(["trade-1"]);
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { clientOrderId: "protective-stop-deferred:plan-1" },
      create: expect.objectContaining({
        accountId: "acct-1",
        symbol: "SHOP.TO",
        side: "SELL",
        orderType: "STOP",
        stopPrice: "60.1500",
        qty: "3.00000000",
        status: "PENDING_NEW",
      }),
    }));
    expect(mocks.fillEngineProcessNewOrder).toHaveBeenCalledWith("stop-order-1");
    expect(mocks.tradeOrderLegUpdate).toHaveBeenCalledWith({
      where: { id: "leg-stop" },
      data: { orderId: "stop-order-1" },
    });
    expect(mocks.tradeEpisodeUpdate).toHaveBeenCalledWith({
      where: { id: "trade-1" },
      data: {
        entryBarClose: "60.2000",
        protectiveStopScheduledFor: null,
      },
    });
  });

  it("is idempotent on re-run when the stop order already exists and is live", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    mocks.orderFindUnique.mockResolvedValue({ id: "stop-order-1", status: "OPEN" });

    const result = await runDeferredProtectiveStopPlacement({ now });

    expect(result.placedCount).toBe(0);
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("re-drives an existing PENDING_NEW stop through the fill engine", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    mocks.orderFindUnique.mockResolvedValue({ id: "stop-order-1", status: "PENDING_NEW" });

    const result = await runDeferredProtectiveStopPlacement({ now });

    expect(result.placedCount).toBe(0);
    expect(mocks.fillEngineProcessNewOrder).toHaveBeenCalledWith("stop-order-1");
  });

  it("falls back to the planned stop price when the entry bar close is unavailable", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    mocks.marketDataServiceGetBars.mockResolvedValue({ bars: [], meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval: "5m", range: "1d" } });

    const result = await runDeferredProtectiveStopPlacement({ now });

    expect(result.placedCount).toBe(1);
    expect(result.fallbackCount).toBe(1);
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        stopPrice: "60.0800",
      }),
    }));
  });

  it("uses planned stop price when the bar fetch throws", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    mocks.marketDataServiceGetBars.mockRejectedValue(new Error("rate limited"));

    const result = await runDeferredProtectiveStopPlacement({ now });

    expect(result.placedCount).toBe(1);
    expect(result.fallbackCount).toBe(1);
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        stopPrice: "60.0800",
      }),
    }));
  });

  it("skips an episode when the protective-stop leg has zero intended qty", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    mocks.tradeOrderLegFindFirst.mockImplementation(async ({ where }) => {
      if (where.role === "PROTECTIVE_STOP") return { id: "leg-stop", intendedQty: new Decimal("0") };
      if (where.role === "ENTRY") return { order: { filledAvgPrice: new Decimal("60.13") } };
      return null;
    });

    const result = await runDeferredProtectiveStopPlacement({ now });

    expect(result.placedCount).toBe(0);
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });
});
