import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

const mocks = vi.hoisted(() => ({
  tradeEpisodeFindMany: vi.fn(),
  positionFindUnique: vi.fn(),
  orderFindUnique: vi.fn(),
  orderUpsert: vi.fn(),
  accountFindUnique: vi.fn(),
  riskReservationFindFirst: vi.fn(),
  exitTradeEpisode: vi.fn(),
  releaseRiskReservation: vi.fn(),
  fillEngineProcessNewOrder: vi.fn(),
  journalOrderEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tradeEpisode: { findMany: mocks.tradeEpisodeFindMany },
    position: { findUnique: mocks.positionFindUnique },
    order: { findUnique: mocks.orderFindUnique, upsert: mocks.orderUpsert },
    account: { findUnique: mocks.accountFindUnique },
    riskReservation: { findFirst: mocks.riskReservationFindFirst },
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: { processNewOrder: mocks.fillEngineProcessNewOrder },
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", () => ({
  exitTradeEpisode: mocks.exitTradeEpisode,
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
    mocks.journalOrderEvent.mockResolvedValue({ id: "journal-1" });
  });

  it("returns zero counts when no episodes are past their deadline", async () => {
    mocks.tradeEpisodeFindMany.mockResolvedValue([]);
    const result = await runObservationWindowSweep({ now });
    expect(result).toEqual({ sweptCount: 0, tradeIds: [], exitOrderIds: [] });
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
