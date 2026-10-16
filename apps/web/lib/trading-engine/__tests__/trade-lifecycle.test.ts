import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(async (fn) => fn(prismaMock)),
    $queryRawUnsafe: vi.fn(),
    tradePlanRecord: { findUnique: vi.fn(), updateMany: vi.fn() },
    riskReservation: { findUnique: vi.fn() },
    dailyRiskState: { updateMany: vi.fn() },
    tradeEpisode: { upsert: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    tradeOrderLeg: { upsert: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    fillAttribution: { upsert: vi.fn(), findMany: vi.fn() },
    order: { updateMany: vi.fn(), findMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import { ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "@/lib/trading-engine/trading-profile";
import {
  applyOcoExitFill,
  attributeFillToTrade,
  calculateProtectionResize,
  createOrLinkTradeEpisodeForPlan,
  exitTradeEpisode,
  findUnprotectedOpenTrades,
  prepareOcoExitFill,
  preventOversellQuantity,
  updateTradeExcursionMetrics,
} from "@/lib/trading-engine/trade-lifecycle";

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  $queryRawUnsafe: ReturnType<typeof vi.fn>;
  tradePlanRecord: Record<string, ReturnType<typeof vi.fn>>;
  riskReservation: Record<string, ReturnType<typeof vi.fn>>;
  dailyRiskState: Record<string, ReturnType<typeof vi.fn>>;
  tradeEpisode: Record<string, ReturnType<typeof vi.fn>>;
  tradeOrderLeg: Record<string, ReturnType<typeof vi.fn>>;
  fillAttribution: Record<string, ReturnType<typeof vi.fn>>;
  order: Record<string, ReturnType<typeof vi.fn>>;
};

const now = new Date("2026-09-08T14:00:00.000Z");

const plan = {
  id: "plan-1",
  accountId: "acct-1",
  signalId: "signal-1",
  qualityDecisionId: "quality-1",
  riskDecisionId: "risk-1",
  profileVersionId: "profile-v1",
  policyVersionId: "risk-policy.v1",
  symbol: "SHOP.TO",
  entryOrder: { quantity: "100" },
  protectiveStop: { quantity: "100" },
  targetOrder: { quantity: "100" },
  timeExitAt: new Date("2026-09-08T19:50:00.000Z"),
  status: "PLANNED",
  idempotencyKey: "plan-key",
  riskDecision: { riskAmount: new Decimal("25.0000") },
};

const trade = {
  id: "trade-1",
  accountId: "acct-1",
  planId: "plan-1",
  symbol: "SHOP.TO",
  status: "OPEN",
  plannedRiskAmount: new Decimal("25.0000"),
  realizedPnl: new Decimal("0"),
  mae: null,
  mfe: null,
  openedAt: null,
  closedAt: null,
  exitReason: null,
};

const entryLeg = {
  id: "leg-entry",
  tradeId: "trade-1",
  planId: "plan-1",
  orderId: "entry-order",
  role: "ENTRY",
  intendedQty: new Decimal("100"),
};

const stopLeg = {
  id: "leg-stop",
  tradeId: "trade-1",
  planId: "plan-1",
  orderId: "stop-order",
  role: "PROTECTIVE_STOP",
  intendedQty: new Decimal("100"),
};

const targetLeg = {
  id: "leg-target",
  tradeId: "trade-1",
  planId: "plan-1",
  orderId: "target-order",
  role: "TARGET",
  intendedQty: new Decimal("100"),
};

describe("trade lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
    prismaMock.tradePlanRecord.findUnique.mockResolvedValue(plan);
    prismaMock.tradePlanRecord.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.riskReservation.findUnique.mockResolvedValue({ sessionId: "session-1" });
    prismaMock.dailyRiskState.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.tradeEpisode.upsert.mockResolvedValue(trade);
    prismaMock.tradeEpisode.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.tradeOrderLeg.upsert.mockImplementation(async ({ create }) => ({ id: `leg-${create.role}`, ...create }));
    prismaMock.tradeOrderLeg.findFirst.mockResolvedValue(entryLeg);
    prismaMock.fillAttribution.upsert.mockResolvedValue({ id: "attr-1" });
    prismaMock.order.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.$queryRawUnsafe.mockResolvedValue([]);
  });

  it("links signal, plan, order legs, and trade episode idempotently", async () => {
    const result = await createOrLinkTradeEpisodeForPlan({
      planId: "plan-1",
      entryOrderId: "entry-order",
      protectiveStopOrderId: "stop-order",
      targetOrderId: "target-order",
      now,
    });

    expect(result).toEqual(trade);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT "id" FROM "trade_plan_records" WHERE "id" = $1 FOR UPDATE',
      "plan-1",
    );
    expect(prismaMock.tradeEpisode.upsert).toHaveBeenCalledWith({
      where: { planId: "plan-1" },
      create: {
        accountId: "acct-1",
        planId: "plan-1",
        symbol: "SHOP.TO",
        status: "OPEN",
        plannedRiskAmount: new Decimal("25.0000"),
        observationDeadline: null,
      },
      update: {},
    });
    expect(prismaMock.tradeOrderLeg.upsert).toHaveBeenCalledTimes(4);
    expect(prismaMock.tradeOrderLeg.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tradeId_role: { tradeId: "trade-1", role: "ENTRY" } },
      create: expect.objectContaining({ orderId: "entry-order", role: "ENTRY", intendedQty: new Decimal("100") }),
    }));
    expect(prismaMock.tradePlanRecord.updateMany).toHaveBeenCalledWith({
      where: { id: "plan-1", status: "PLANNED" },
      data: { status: "ACTIVE" },
    });
  });

  it("attributes fills exactly once and marks entry trades opened", async () => {
    const attributed = await attributeFillToTrade({
      fill: {
        id: "fill-1",
        orderId: "entry-order",
        symbol: "SHOP.TO",
        side: "BUY",
        qty: new Decimal("40"),
        price: new Decimal("12.50"),
        commission: new Decimal("1.00"),
        filledAt: now,
      },
      now,
    });

    expect(attributed).toBe(true);
    expect(prismaMock.fillAttribution.upsert).toHaveBeenCalledWith({
      where: { fillId: "fill-1" },
      create: {
        tradeId: "trade-1",
        orderLegId: "leg-entry",
        fillId: "fill-1",
        qty: new Decimal("40"),
        price: new Decimal("12.50"),
        commission: new Decimal("1.00"),
        attributedAt: now,
      },
      update: {},
    });
    expect(prismaMock.tradeEpisode.updateMany).toHaveBeenCalledWith({
      where: { id: "trade-1", openedAt: null },
      data: { openedAt: now },
    });
  });

  it("resizes protection requirements after partial entry fills", () => {
    expect(calculateProtectionResize({
      entryFilledQty: "40",
      activeProtectiveQty: "0",
      activeTargetQty: "20",
    })).toEqual({
      protectiveStopQtyNeeded: "40.00000000",
      targetQtyNeeded: "20.00000000",
      unprotectedQty: "40.00000000",
    });
  });

  it("does not mutate realized P&L when attributing exit fills without cost-basis context", async () => {
    prismaMock.tradeOrderLeg.findFirst.mockResolvedValue(targetLeg);

    const attributed = await attributeFillToTrade({
      fill: {
        id: "fill-exit-1",
        orderId: "target-order",
        symbol: "SHOP.TO",
        side: "SELL",
        qty: new Decimal("40"),
        price: new Decimal("13.20"),
        commission: new Decimal("1.00"),
        filledAt: now,
      },
      now,
    });

    expect(attributed).toBe(true);
    expect(prismaMock.tradeEpisode.updateMany).not.toHaveBeenCalled();
  });

  it("locks the trade and cancels sibling exits before an exit fill is allowed", async () => {
    prismaMock.tradeOrderLeg.findFirst.mockResolvedValue(stopLeg);
    prismaMock.tradeEpisode.findUnique.mockResolvedValue({ ...trade, orderLegs: [entryLeg, stopLeg, targetLeg] });
    prismaMock.order.findMany.mockResolvedValue([{ id: "stop-order" }]);

    const result = await prepareOcoExitFill({ orderId: "stop-order", client: prismaMock as never, now });

    expect(result).toEqual({ autonomousExit: true, allowed: true });
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT "id" FROM "trade_episodes" WHERE "id" = $1 FOR UPDATE',
      "trade-1",
    );
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: "target-order",
        accountId: "acct-1",
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
      },
      data: {
        status: "CANCELED",
        canceledAt: now,
        statusMessage: "OCO sibling exit started filling",
      },
    });
  });

  it("blocks an exit fill when its trade is already closed", async () => {
    prismaMock.tradeOrderLeg.findFirst.mockResolvedValue(targetLeg);
    prismaMock.tradeEpisode.findUnique.mockResolvedValue({ ...trade, status: "CLOSED", orderLegs: [entryLeg, stopLeg, targetLeg] });

    await expect(prepareOcoExitFill({ orderId: "target-order", client: prismaMock as never, now }))
      .resolves.toEqual({ autonomousExit: true, allowed: false });
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
  });

  it("persists closed v3 P&L and stop-out symbol into the matching session risk state", async () => {
    prismaMock.tradePlanRecord.findUnique.mockResolvedValue({
      ...plan,
      profileVersionId: ROSS_CAMERON_TSX_MOMENTUM_PROFILE.profileVersionId,
    });
    prismaMock.tradeEpisode.findUnique.mockResolvedValue({ ...trade, orderLegs: [entryLeg, stopLeg, targetLeg] });
    prismaMock.fillAttribution.findMany.mockResolvedValue([
      { qty: new Decimal("100"), price: new Decimal("10"), commission: new Decimal("0.1"), orderLeg: { role: "ENTRY" } },
      { qty: new Decimal("100"), price: new Decimal("9.5"), commission: new Decimal("0.1"), orderLeg: { role: "PROTECTIVE_STOP" } },
    ]);

    await applyOcoExitFill({ tradeId: "trade-1", filledExitOrderId: "stop-order", exitReason: "stop", now });

    expect(prismaMock.dailyRiskState.updateMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1", sessionId: "session-1" },
      data: {
        realizedPnl: { increment: "-50.2000" },
        consecutiveLosses: { increment: 1 },
        stoppedSymbols: { push: "SHOP.TO" },
      },
    });
  });

  it("enforces OCO by canceling sibling exits and closing the trade exactly once", async () => {
    prismaMock.tradeEpisode.findUnique.mockResolvedValue({ ...trade, orderLegs: [entryLeg, stopLeg, targetLeg] });

    const result = await applyOcoExitFill({
      tradeId: "trade-1",
      filledExitOrderId: "target-order",
      exitReason: "target",
      now,
    });

    expect(result).toEqual({ closed: true, canceledSiblingOrderIds: ["stop-order"] });
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
      where: {
        id: "stop-order",
        accountId: "acct-1",
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
      },
      data: { status: "CANCELED", canceledAt: now, statusMessage: "OCO canceled after target exit" },
    });
    expect(prismaMock.tradeEpisode.updateMany).toHaveBeenCalledWith({
      where: { id: "trade-1", status: "OPEN" },
      data: { status: "CLOSED", closedAt: now, exitReason: "target" },
    });
  });

  it("handles already closed or non-exit OCO races without canceling siblings", async () => {
    prismaMock.tradeEpisode.findUnique
      .mockResolvedValueOnce({ ...trade, status: "CLOSED", orderLegs: [entryLeg, stopLeg, targetLeg] })
      .mockResolvedValueOnce({ ...trade, orderLegs: [entryLeg, stopLeg, targetLeg] });

    await expect(applyOcoExitFill({ tradeId: "trade-1", filledExitOrderId: "target-order", exitReason: "reconciliation", now }))
      .resolves.toEqual({ closed: false, canceledSiblingOrderIds: [] });
    await expect(applyOcoExitFill({ tradeId: "trade-1", filledExitOrderId: "entry-order", exitReason: "reconciliation", now }))
      .resolves.toEqual({ closed: false, canceledSiblingOrderIds: [] });
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
  });

  it("supports all explicit exit reasons for stop, target, time, emergency, and reconciliation races", async () => {
    for (const exitReason of ["stop", "target", "time", "emergency", "reconciliation"] as const) {
      vi.clearAllMocks();
      prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
      prismaMock.tradeEpisode.findUnique.mockResolvedValue({ ...trade, orderLegs: [entryLeg, stopLeg, targetLeg] });
      prismaMock.tradeEpisode.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.tradePlanRecord.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      const result = await applyOcoExitFill({ tradeId: "trade-1", filledExitOrderId: "stop-order", exitReason, now });

      expect(result.closed).toBe(true);
      expect(prismaMock.tradeEpisode.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ exitReason }),
      }));
    }
  });

  it("prevents over-selling by capping requested exit quantity to open position", () => {
    expect(preventOversellQuantity({ positionQty: "25", requestedExitQty: "40" })).toEqual({
      allowed: false,
      cappedQty: "25.00000000",
    });
    expect(preventOversellQuantity({ positionQty: "25", requestedExitQty: "10" })).toEqual({
      allowed: true,
      cappedQty: "10.00000000",
    });
  });

  it("tracks MAE, MFE, and open risk from current price", async () => {
    const result = await updateTradeExcursionMetrics({
      tradeId: "trade-1",
      entryAvgPrice: "12.50",
      currentPrice: "12.20",
      openQty: "40",
      now,
    });

    expect(result).toEqual({ mae: "-12.0000", mfe: "0.0000", openRisk: "12.0000" });
    expect(prismaMock.tradeEpisode.updateMany).toHaveBeenCalledWith({
      where: { id: "trade-1", status: "OPEN" },
      data: { mae: new Decimal("-12.0000"), mfe: new Decimal("0.0000"), updatedAt: now },
    });
  });

  it("finds open trades with unprotected filled quantity beyond tolerance", async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue([
      { tradeId: "trade-1", symbol: "SHOP.TO", entryQty: new Decimal("40"), stopQty: new Decimal("25") },
    ]);

    const result = await findUnprotectedOpenTrades({ toleranceQty: "0.0001" });

    expect(result).toEqual([{ tradeId: "trade-1", symbol: "SHOP.TO", unprotectedQty: "15.00000000" }]);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining("HAVING"), new Decimal("0.0001"));
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining("o.\"status\" IN ('ACCEPTED', 'OPEN', 'PARTIALLY_FILLED')"), new Decimal("0.0001"));
  });

  it("scopes unprotected-trade checks to the selected paper account", async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue([]);

    await findUnprotectedOpenTrades({ accountId: "acct-1" });

    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('AND t."accountId" = $2'),
      new Decimal(0),
      "acct-1",
    );
  });

  it("force-closes an open trade past the observation window and cancels its stop", async () => {
    prismaMock.tradeEpisode.findUnique.mockResolvedValue({
      ...trade,
      orderLegs: [entryLeg, stopLeg],
      plan: { id: "plan-1" },
    });
    prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

    const result = await exitTradeEpisode({
      tradeId: "trade-1",
      exitReason: "window_expired",
      now,
    });

    expect(result).toEqual({ closed: true, canceledOrderIds: ["stop-order"] });
    expect(prismaMock.tradeEpisode.updateMany).toHaveBeenCalledWith({
      where: { id: "trade-1", status: "OPEN" },
      data: { status: "CLOSED", closedAt: now, exitReason: "window_expired" },
    });
    expect(prismaMock.tradePlanRecord.updateMany).toHaveBeenCalledWith({
      where: { id: "plan-1", status: { in: ["PLANNED", "ACTIVE"] } },
      data: { status: "COMPLETED", completedAt: now },
    });
  });

  it("is idempotent: a second call on the same episode is a no-op", async () => {
    prismaMock.tradeEpisode.findUnique.mockResolvedValue({ ...trade, status: "CLOSED", orderLegs: [entryLeg, stopLeg] });

    await expect(exitTradeEpisode({ tradeId: "trade-1", exitReason: "window_expired", now }))
      .resolves.toEqual({ closed: false, canceledOrderIds: [] });
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.tradeEpisode.updateMany).not.toHaveBeenCalled();
  });
});
