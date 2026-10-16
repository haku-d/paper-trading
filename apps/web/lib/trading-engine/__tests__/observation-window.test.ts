import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

const mocks = vi.hoisted(() => ({
  tradeEpisodeFindMany: vi.fn(),
  tradeEpisodeUpdateMany: vi.fn(),
  tradeOrderLegFindFirst: vi.fn(),
  tradeOrderLegUpsert: vi.fn(),
  fillFindMany: vi.fn(),
  fillFindUnique: vi.fn(),
  positionFindUnique: vi.fn(),
  orderFindUnique: vi.fn(),
  orderUpsert: vi.fn(),
  accountFindUnique: vi.fn(),
  riskReservationFindFirst: vi.fn(),
  exitTradeEpisode: vi.fn(),
  releaseRiskReservation: vi.fn(),
  fillEngineProcessNewOrder: vi.fn(),
  journalOrderEvent: vi.fn(),
  attributeFillToTrade: vi.fn(),
  marketDataGetBars: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tradeEpisode: { findMany: mocks.tradeEpisodeFindMany, updateMany: mocks.tradeEpisodeUpdateMany },
    tradeOrderLeg: { findFirst: mocks.tradeOrderLegFindFirst, upsert: mocks.tradeOrderLegUpsert },
    fill: { findMany: mocks.fillFindMany, findUnique: mocks.fillFindUnique },
    position: { findUnique: mocks.positionFindUnique },
    order: { findUnique: mocks.orderFindUnique, upsert: mocks.orderUpsert },
    account: { findUnique: mocks.accountFindUnique },
    riskReservation: { findFirst: mocks.riskReservationFindFirst },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getBars: mocks.marketDataGetBars },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: { processNewOrder: mocks.fillEngineProcessNewOrder },
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", () => ({
  exitTradeEpisode: mocks.exitTradeEpisode,
  attributeFillToTrade: mocks.attributeFillToTrade,
}));

vi.mock("@/lib/trading-engine/risk-reservations", () => ({
  releaseRiskReservation: mocks.releaseRiskReservation,
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalOrderEvent: mocks.journalOrderEvent,
}));

import { runObservationWindowSweep } from "@/lib/trading-engine/observation-window";

const now = new Date("2026-09-10T14:30:00.000Z");

function openEpisode(overrides: Record<string, unknown> = {}) {
  return {
    id: "trade-1",
    accountId: "acct-1",
    planId: "plan-1",
    symbol: "SHOP.TO",
    ...overrides,
  };
}

describe("runObservationWindowSweep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tradeEpisodeFindMany.mockResolvedValue([]);
    mocks.exitTradeEpisode.mockResolvedValue({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.releaseRiskReservation.mockResolvedValue(true);
    mocks.fillEngineProcessNewOrder.mockResolvedValue(undefined);
    mocks.orderFindUnique.mockResolvedValue(null);
    mocks.orderUpsert.mockResolvedValue({ id: "exit-order-1" });
    mocks.positionFindUnique.mockResolvedValue({ quantity: new Decimal("3"), reservedQty: new Decimal("0") });
    mocks.accountFindUnique.mockResolvedValue({ userId: "user-1" });
    mocks.tradeOrderLegUpsert.mockResolvedValue({ id: "sweep-leg-1" });
    mocks.fillFindMany.mockResolvedValue([]);
    mocks.fillFindUnique.mockResolvedValue(null);
    mocks.attributeFillToTrade.mockResolvedValue(true);
    mocks.journalOrderEvent.mockResolvedValue({ id: "journal-1" });
  });

  it("flattens every open trade at the configured strategy cutoff before its observation deadline", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.positionFindUnique
      .mockResolvedValueOnce({ quantity: new Decimal("3"), reservedQty: new Decimal("0") })
      .mockResolvedValueOnce({ quantity: new Decimal("0"), reservedQty: new Decimal("0") });

    const result = await runObservationWindowSweep({
      now,
      forcedExitAt: new Date(now.getTime() - 1),
    });

    expect(result.sweptCount).toBe(1);
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ statusMessage: "momentum_exit:flatten_1350" }),
    }));
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith({
      tradeId: "trade-1",
      exitReason: "flatten_1350",
      now,
    });
  });

  it("keeps the episode and protective stop open when forced flatten leaves shares", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.positionFindUnique
      .mockResolvedValueOnce({ quantity: new Decimal("3"), reservedQty: new Decimal("0") })
      .mockResolvedValueOnce({ quantity: new Decimal("1"), reservedQty: new Decimal("0") });

    const result = await runObservationWindowSweep({
      now,
      forcedExitAt: new Date(now.getTime() - 1),
    });

    expect(result.sweptCount).toBe(0);
    expect(mocks.exitTradeEpisode).not.toHaveBeenCalled();
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
  });

  it("returns zero counts when no episodes are past their deadline", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([]);
    const result = await runObservationWindowSweep({ now });
    expect(result).toEqual({ sweptCount: 0, extendedCount: 0, tradeIds: [], exitOrderIds: [] });
    expect(mocks.exitTradeEpisode).not.toHaveBeenCalled();
  });

  it("places a market SELL exit order, drives it through the fill engine, and releases the risk reservation", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce({
      id: "reservation-1",
      accountId: "acct-1",
      sessionId: "session-1",
      riskAmount: "10.0000",
      cashAmount: "100.0000",
      status: "CONSUMED",
    });

    const result = await runObservationWindowSweep({ now });

    expect(result).toEqual({
      sweptCount: 1,
      extendedCount: 0,
      tradeIds: ["trade-1"],
      exitOrderIds: ["exit-order-1"],
    });
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { clientOrderId: "window-expired-exit:plan-1" },
      create: expect.objectContaining({
        accountId: "acct-1",
        symbol: "SHOP.TO",
        side: "SELL",
        orderType: "MARKET",
        timeInForce: "DAY",
        qty: "3.00000000",
        status: "PENDING_NEW",
      }),
      update: {},
    }));
    expect(mocks.fillEngineProcessNewOrder).toHaveBeenCalledWith("exit-order-1");
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith({
      tradeId: "trade-1",
      exitReason: "window_expired",
      now,
    });
    expect(mocks.releaseRiskReservation).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: "reservation-1",
      accountId: "acct-1",
      sessionId: "session-1",
      reason: "trade-window_expired",
      now,
    }));
    expect(mocks.journalOrderEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "acct-1",
      eventType: "ORDER_SUBMITTED",
      orderId: "exit-order-1",
      planId: "plan-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
    }));
  });

  it("is idempotent: a second sweep reuses the existing exit order without re-placing it", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([openEpisode()]);
    // First run: no existing exit order, creates one.
    mocks.orderFindUnique.mockResolvedValueOnce(null);
    // Second run: existing exit order is still PENDING_NEW, drives it through the fill engine.
    mocks.orderFindUnique.mockResolvedValueOnce({
      id: "exit-order-1",
      status: "PENDING_NEW",
      filledQty: new Decimal("0"),
      qty: new Decimal("3"),
    });

    const firstResult = await runObservationWindowSweep({ now });
    const secondResult = await runObservationWindowSweep({ now });

    expect(firstResult.exitOrderIds).toEqual(["exit-order-1"]);
    expect(secondResult.exitOrderIds).toEqual(["exit-order-1"]);
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.fillEngineProcessNewOrder).toHaveBeenCalledTimes(2);
  });

  it("skips the exit order and just closes the episode if the position is already at zero", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: [] });
    mocks.positionFindUnique.mockResolvedValueOnce({ quantity: new Decimal("0"), reservedQty: new Decimal("0") });

    const result = await runObservationWindowSweep({ now });

    expect(result).toEqual({
      sweptCount: 1,
      extendedCount: 0,
      tradeIds: ["trade-1"],
      exitOrderIds: [],
    });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
    expect(mocks.fillEngineProcessNewOrder).not.toHaveBeenCalled();
  });

  it("subtracts reserved quantity from the exit order qty", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.positionFindUnique.mockResolvedValueOnce({ quantity: new Decimal("5"), reservedQty: new Decimal("2") });

    const result = await runObservationWindowSweep({ now });

    expect(result.exitOrderIds).toEqual(["exit-order-1"]);
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        qty: "3.00000000",
        reservedQty: "3.00000000",
      }),
    }));
  });

  it("skips risk-release when the reservation is not in CONSUMED status", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce({
      id: "reservation-1",
      accountId: "acct-1",
      sessionId: "session-1",
      riskAmount: "10.0000",
      cashAmount: "100.0000",
      status: "ACTIVE",
    });

    const result = await runObservationWindowSweep({ now });

    expect(result.sweptCount).toBe(1);
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
  });
});

describe("runObservationWindowSweep with continuation gate enabled", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tradeEpisodeFindMany.mockResolvedValue([]);
    mocks.exitTradeEpisode.mockResolvedValue({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.releaseRiskReservation.mockResolvedValue(true);
    mocks.fillEngineProcessNewOrder.mockResolvedValue(undefined);
    mocks.orderFindUnique.mockResolvedValue(null);
    mocks.orderUpsert.mockResolvedValue({ id: "exit-order-1" });
    mocks.positionFindUnique.mockResolvedValue({ quantity: new Decimal("3"), reservedQty: new Decimal("0") });
    mocks.accountFindUnique.mockResolvedValue({ userId: "user-1" });
    mocks.journalOrderEvent.mockResolvedValue({ id: "journal-1" });
    // Default: gate HOLD result — strong uptrend bars relative to the
    // entry timestamp (2026-09-10T14:00:00.000Z = 1789048800 seconds).
    mocks.marketDataGetBars.mockResolvedValue({
      bars: [
        { time: 1789048800, open: 10, high: 10.1, low: 9.95, close: 10.0, volume: 1000 },
        { time: 1789049100, open: 10.1, high: 10.3, low: 10.05, close: 10.25, volume: 1500 },
        { time: 1789049400, open: 10.25, high: 10.4, low: 10.2, close: 10.35, volume: 1500 },
        { time: 1789049700, open: 10.35, high: 10.5, low: 10.3, close: 10.45, volume: 1500 },
      ],
    });
    mocks.tradeOrderLegFindFirst.mockResolvedValue({
      order: { filledAvgPrice: new Decimal("10.0"), filledAt: new Date("2026-09-10T14:00:00.000Z") },
    });
    mocks.tradeEpisodeUpdateMany.mockResolvedValue({ count: 1 });
  });

  const gateEnabledConfig = {
    enabled: true,
    maxExtensions: 1,
    emaPeriod: 20,
    priorWindowBars: 3,
    clauses: {
      priceAboveVwap: true,
      priceAboveEma20: true,
      noLowerLow: true,
      healthyVolume: true,
      profitThresholdBps: 10,
    },
  };

  it("extends the deadline and skips the exit when gate returns HOLD", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([
      openEpisode({ openedAt: new Date("2026-09-10T14:00:00.000Z") }),
    ]);
    const result = await runObservationWindowSweep({
      now,
      gateConfig: gateEnabledConfig,
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result).toEqual({
      sweptCount: 0,
      extendedCount: 1,
      tradeIds: [],
      exitOrderIds: [],
    });
    expect(mocks.tradeEpisodeUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "trade-1", status: "OPEN" }),
      data: expect.objectContaining({
        continuationExtensionsUsed: { increment: 1 },
        lastGateEvaluationAt: now,
      }),
    }));
    expect(mocks.exitTradeEpisode).not.toHaveBeenCalled();
  });

  it("force-closes with gate_failed_clauses when a clause fails", async () => {
    // Declining bars → EMA / VWAP / volume / lower-low fail.
    mocks.marketDataGetBars.mockResolvedValueOnce({
      bars: [
        { time: 1789048800, open: 10.0, high: 10.1, low: 9.95, close: 10.0, volume: 1000 },
        { time: 1789049100, open: 10.0, high: 10.05, low: 9.5, close: 9.6, volume: 500 },
        { time: 1789049400, open: 9.6, high: 9.65, low: 9.3, close: 9.4, volume: 400 },
      ],
    });
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce(null);

    const result = await runObservationWindowSweep({
      now,
      gateConfig: gateEnabledConfig,
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result.sweptCount).toBe(1);
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      tradeId: "trade-1",
      exitReason: "gate_failed_clauses",
    }));
  });

  it("force-closes with gate_max_extensions when the episode already used its extension budget", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([
      openEpisode({ continuationExtensionsUsed: 1 }),
    ]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce(null);

    const result = await runObservationWindowSweep({
      now,
      gateConfig: { ...gateEnabledConfig, maxExtensions: 1 },
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result.sweptCount).toBe(1);
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      exitReason: "gate_max_extensions",
    }));
  });

  it("force-closes with profit_protection before extending a retraced winner", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([
      openEpisode({ openedAt: new Date("2026-09-10T14:00:00.000Z"), continuationExtensionsUsed: 3 }),
    ]);
    mocks.marketDataGetBars.mockResolvedValueOnce({
      bars: [
        { time: 1789048800, open: 10.0, high: 10.1, low: 9.95, close: 10.0, volume: 1000 },
        { time: 1789049100, open: 10.1, high: 10.5, low: 10.05, close: 10.45, volume: 1500 },
        { time: 1789049400, open: 10.45, high: 10.7, low: 10.4, close: 10.65, volume: 1500 },
        { time: 1789049700, open: 10.65, high: 10.7, low: 10.25, close: 10.30, volume: 1500 },
      ],
    });
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce(null);

    const result = await runObservationWindowSweep({
      now,
      gateConfig: { ...gateEnabledConfig, maxExtensions: 4 },
      profitProtectionConfig: {
        enabled: true,
        minMfeBps: 50,
        maxRetracementPct: 45,
        requireContinuationExtension: true,
        minContinuationExtensions: 3,
      },
      windowBars: 3,
      barIntervalMinutes: 5,
    });

    expect(result).toMatchObject({ sweptCount: 1, extendedCount: 0, tradeIds: ["trade-1"] });
    expect(mocks.tradeEpisodeUpdateMany).not.toHaveBeenCalled();
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      tradeId: "trade-1",
      exitReason: "profit_protection",
    }));
  });

  it("force-closes with gate_data_unavailable when the bar fetch throws", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.marketDataGetBars.mockRejectedValueOnce(new Error("rate limited"));
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce(null);

    const result = await runObservationWindowSweep({
      now,
      gateConfig: gateEnabledConfig,
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result.sweptCount).toBe(1);
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      exitReason: "gate_data_unavailable",
    }));
  });

  it("force-closes with gate_data_unavailable when the entry leg is missing", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.tradeOrderLegFindFirst.mockResolvedValueOnce(null);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce(null);

    const result = await runObservationWindowSweep({
      now,
      gateConfig: gateEnabledConfig,
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result.sweptCount).toBe(1);
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      exitReason: "gate_data_unavailable",
    }));
  });

  it("skips extension silently when the optimistic-lock update returns count=0", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.tradeEpisodeUpdateMany.mockResolvedValueOnce({ count: 0 });

    const result = await runObservationWindowSweep({
      now,
      gateConfig: gateEnabledConfig,
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result).toEqual({
      sweptCount: 0,
      extendedCount: 0,
      tradeIds: [],
      exitOrderIds: [],
    });
    expect(mocks.exitTradeEpisode).not.toHaveBeenCalled();
  });

  it("does not evaluate the gate when gateConfig is null", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValueOnce([openEpisode()]);
    mocks.exitTradeEpisode.mockResolvedValueOnce({ closed: true, canceledOrderIds: ["stop-1"] });
    mocks.riskReservationFindFirst.mockResolvedValueOnce(null);

    const result = await runObservationWindowSweep({
      now,
      gateConfig: null,
      windowBars: 3,
      barIntervalMinutes: 5,
    });
    expect(result.sweptCount).toBe(1);
    expect(mocks.exitTradeEpisode).toHaveBeenCalledWith(expect.objectContaining({
      exitReason: "window_expired",
    }));
    expect(mocks.tradeOrderLegFindFirst).not.toHaveBeenCalled();
    expect(mocks.marketDataGetBars).not.toHaveBeenCalled();
  });
});
