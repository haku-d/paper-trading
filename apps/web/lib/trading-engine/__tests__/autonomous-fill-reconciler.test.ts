import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

const mocks = vi.hoisted(() => ({
  fillFindMany: vi.fn(),
  tradeOrderLegFindFirst: vi.fn(),
  positionFindUnique: vi.fn(),
  riskReservationFindUnique: vi.fn(),
  tradeEpisodeFindUnique: vi.fn(),
  attributeFillToTrade: vi.fn(),
  attachProtectionForEntryFill: vi.fn(),
  closeAutonomousPaperTrade: vi.fn(),
  consumeRiskReservation: vi.fn(),
  releaseRiskReservation: vi.fn(),
  journalOrderEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    fill: { findMany: mocks.fillFindMany },
    tradeOrderLeg: { findFirst: mocks.tradeOrderLegFindFirst },
    position: { findUnique: mocks.positionFindUnique },
    riskReservation: { findUnique: mocks.riskReservationFindUnique },
    tradeEpisode: { findUnique: mocks.tradeEpisodeFindUnique },
  },
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", () => ({
  attributeFillToTrade: mocks.attributeFillToTrade,
}));

vi.mock("@/lib/trading-engine/autonomous-paper-engine", () => ({
  attachProtectionForEntryFill: mocks.attachProtectionForEntryFill,
  closeAutonomousPaperTrade: mocks.closeAutonomousPaperTrade,
}));

vi.mock("@/lib/trading-engine/risk-reservations", () => ({
  consumeRiskReservation: mocks.consumeRiskReservation,
  releaseRiskReservation: mocks.releaseRiskReservation,
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalOrderEvent: mocks.journalOrderEvent,
}));

import { reconcileAutonomousPaperFills } from "@/lib/trading-engine/autonomous-fill-reconciler";

const filledAt = new Date("2026-09-08T15:00:00.000Z");
const protectiveStop = {
  role: "PROTECTIVE_STOP",
  side: "SELL",
  orderType: "STOP",
  timeInForce: "GTC",
  quantity: "5.00000000",
  stopPrice: "9.5000",
  idempotencyKey: "plan-1:protective-stop",
};
const targetOrder = {
  role: "TARGET",
  side: "SELL",
  orderType: "LIMIT",
  timeInForce: "GTC",
  quantity: "5.00000000",
  limitPrice: "11.0000",
  idempotencyKey: "plan-1:target",
};

function fill(overrides: Record<string, unknown> = {}) {
  return {
    id: "fill-1",
    orderId: "entry-order-1",
    symbol: "TEST.TO",
    side: "BUY",
    qty: new Decimal("5"),
    price: new Decimal("10"),
    commission: new Decimal("1"),
    filledAt,
    order: { accountId: "account-1" },
    ...overrides,
  };
}

function tradeLeg(role: "ENTRY" | "PROTECTIVE_STOP" | "TARGET" | "TIME_EXIT" | "EMERGENCY_EXIT", statusMessage: string | null = null) {
  return {
    id: `${role.toLowerCase()}-leg`,
    role,
    orderId: role === "ENTRY" ? "entry-order-1" : `${role.toLowerCase()}-order-1`,
    order: { statusMessage },
    trade: {
      id: "trade-1",
      status: "OPEN",
      plan: {
        id: "plan-1",
        protectiveStop,
        targetOrder,
        account: { userId: "user-1" },
        riskDecision: {
          reservation: {
            id: "reservation-1",
            sessionId: "session-1",
            riskAmount: new Decimal("2.50"),
            cashAmount: new Decimal("50"),
          },
        },
      },
      orderLegs: [
        {
          role: "ENTRY",
          order: { qty: new Decimal("5"), filledQty: new Decimal("5"), filledAvgPrice: new Decimal("10"), status: "FILLED" },
        },
        { role: "PROTECTIVE_STOP", order: null },
        { role: "TARGET", order: null },
      ],
    },
  };
}

describe("autonomous fill reconciliation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.attributeFillToTrade.mockResolvedValue(true);
    mocks.attachProtectionForEntryFill.mockResolvedValue({
      protectiveStopOrderId: "stop-order-1",
      targetOrderId: "target-order-1",
      unprotectedQty: "5.00000000",
    });
    mocks.consumeRiskReservation.mockResolvedValue(true);
    mocks.releaseRiskReservation.mockResolvedValue(true);
    mocks.tradeEpisodeFindUnique.mockResolvedValue({ status: "CLOSED" });
    mocks.closeAutonomousPaperTrade.mockResolvedValue({
      closed: true,
      riskReleased: true,
      cappedExitQty: "5.00000000",
      canceledSiblingOrderIds: ["stop-order-1"],
    });
  });

  it("attributes an entry fill, attaches stop and target protection, and consumes risk", async () => {
    const entryFill = fill();
    mocks.fillFindMany.mockResolvedValue([entryFill]);
    mocks.tradeOrderLegFindFirst.mockResolvedValue(tradeLeg("ENTRY"));

    await expect(reconcileAutonomousPaperFills({ accountId: "account-1", orderId: "entry-order-1" }))
      .resolves.toBe(1);

    expect(mocks.attributeFillToTrade).toHaveBeenCalledWith({ fill: entryFill });
    expect(mocks.attachProtectionForEntryFill).toHaveBeenCalledWith({
      accountId: "account-1",
      userId: "user-1",
      planId: "plan-1",
      tradeId: "trade-1",
      symbol: "TEST.TO",
      entryFilledQty: new Decimal("5"),
      currentProtectiveQty: new Decimal("0"),
      currentTargetQty: new Decimal("0"),
      protectiveStop,
      target: targetOrder,
    });
    expect(mocks.consumeRiskReservation).toHaveBeenCalledWith({
      reservationId: "reservation-1",
      accountId: "account-1",
      now: filledAt,
    });
    expect(mocks.journalOrderEvent).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "ORDER_FILLED",
      orderId: "entry-order-1",
      tradeId: "trade-1",
    }));
  });

  it("closes a target fill through OCO and releases its consumed risk", async () => {
    const targetFill = fill({
      id: "target-fill-1",
      orderId: "target-order-1",
      side: "SELL",
      price: new Decimal("11"),
    });
    mocks.fillFindMany.mockResolvedValue([targetFill]);
    mocks.tradeOrderLegFindFirst.mockResolvedValue(tradeLeg("TARGET"));
    mocks.positionFindUnique.mockResolvedValue(null);

    await expect(reconcileAutonomousPaperFills({ accountId: "account-1" })).resolves.toBe(1);

    expect(mocks.attributeFillToTrade).toHaveBeenCalledWith({ fill: targetFill });
    expect(mocks.attributeFillToTrade.mock.invocationCallOrder[0]).toBeLessThan(mocks.closeAutonomousPaperTrade.mock.invocationCallOrder[0]);
    expect(mocks.closeAutonomousPaperTrade).toHaveBeenCalledWith(expect.objectContaining({
      tradeId: "trade-1",
      filledExitOrderId: "target-order-1",
      exitReason: "target_2R",
      reservationId: "reservation-1",
      sessionId: "session-1",
      positionQty: new Decimal("5"),
      exitQty: new Decimal("5"),
    }));
    expect(mocks.attachProtectionForEntryFill).not.toHaveBeenCalled();
    expect(mocks.consumeRiskReservation).not.toHaveBeenCalled();
  });

  it.each([
    ["PROTECTIVE_STOP", "momentum_exit:profit_lock", "profit_lock"],
    ["EMERGENCY_EXIT", "momentum_exit:spike_sell", "spike_sell"],
    ["TIME_EXIT", "momentum_exit:flatten_1350", "flatten_1350"],
  ] as const)("persists the %s strategy exit tag from its order", async (role, statusMessage, expectedReason) => {
    const exitLeg = tradeLeg(role, statusMessage);
    const exitFill = fill({
      id: `exit-fill-${expectedReason}`,
      orderId: exitLeg.orderId,
      side: "SELL",
    });
    mocks.fillFindMany.mockResolvedValue([exitFill]);
    mocks.tradeOrderLegFindFirst.mockResolvedValue(exitLeg);
    mocks.positionFindUnique.mockResolvedValue(null);

    await reconcileAutonomousPaperFills({ accountId: "account-1" });

    expect(mocks.closeAutonomousPaperTrade).toHaveBeenCalledWith(expect.objectContaining({
      exitReason: expectedReason,
    }));
  });

  it("attributes a partial exit fill without closing the trade or releasing risk", async () => {
    const targetFill = fill({ id: "partial-target-fill-1", orderId: "target-order-1", side: "SELL" });
    mocks.fillFindMany.mockResolvedValue([targetFill]);
    mocks.tradeOrderLegFindFirst.mockResolvedValue(tradeLeg("TARGET"));
    mocks.positionFindUnique.mockResolvedValue({ quantity: new Decimal("2") });

    await expect(reconcileAutonomousPaperFills({ accountId: "account-1" })).resolves.toBe(1);

    expect(mocks.closeAutonomousPaperTrade).not.toHaveBeenCalled();
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
    expect(mocks.attributeFillToTrade).toHaveBeenCalledWith({ fill: targetFill });
  });

  it("finishes releasing risk after an interrupted close", async () => {
    const targetFill = fill({ id: "target-fill-1", orderId: "target-order-1", side: "SELL" });
    const closedTargetLeg = tradeLeg("TARGET");
    closedTargetLeg.trade.status = "CLOSED";
    mocks.fillFindMany.mockResolvedValue([targetFill]);
    mocks.tradeOrderLegFindFirst.mockResolvedValue(closedTargetLeg);
    mocks.positionFindUnique.mockResolvedValue(null);
    mocks.closeAutonomousPaperTrade.mockResolvedValue({
      closed: false,
      riskReleased: false,
      cappedExitQty: "5.00000000",
      canceledSiblingOrderIds: [],
    });

    await expect(reconcileAutonomousPaperFills({ accountId: "account-1" })).resolves.toBe(1);

    expect(mocks.releaseRiskReservation).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: "reservation-1",
      accountId: "account-1",
      sessionId: "session-1",
      reason: "trade-target_2R",
    }));
    expect(mocks.attributeFillToTrade).toHaveBeenCalledWith({ fill: targetFill });
  });

  it("does not mark an entry fill attributed when protection attachment fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.fillFindMany.mockResolvedValue([fill()]);
    mocks.tradeOrderLegFindFirst.mockResolvedValue(tradeLeg("ENTRY"));
    mocks.attachProtectionForEntryFill.mockRejectedValue(new Error("protection unavailable"));

    await expect(reconcileAutonomousPaperFills({ accountId: "account-1" })).resolves.toBe(0);

    expect(mocks.attributeFillToTrade).not.toHaveBeenCalled();
    expect(mocks.consumeRiskReservation).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "[AutonomousFillReconciler] Failed to reconcile fill fill-1:",
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });

  it("does nothing when all autonomous fills are already attributed", async () => {
    mocks.fillFindMany.mockResolvedValue([]);

    await expect(reconcileAutonomousPaperFills({ accountId: "account-1" })).resolves.toBe(0);

    expect(mocks.attributeFillToTrade).not.toHaveBeenCalled();
  });
});
