import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    engineJournalEntry: { upsert: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  calculateTradeJournalMetrics,
  journalOrderEvent,
  journalRiskReleased,
  journalSignalRejected,
  journalSignalTriggered,
  journalTradeCompleted,
  journalTradePlanned,
  journalTradeRejected,
} from "@/lib/trading-engine/journal";

const prismaMock = prisma as unknown as {
  engineJournalEntry: { upsert: ReturnType<typeof vi.fn> };
};

const now = new Date("2026-09-08T15:00:00.000Z");

describe("engine journal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.engineJournalEntry.upsert.mockImplementation(async ({ where, create }) => ({
      id: "journal-1",
      idempotencyKey: where.idempotencyKey,
      eventType: create.eventType,
    }));
  });

  it("records triggered signals with evidence and score using an idempotency key", async () => {
    await journalSignalTriggered({
      userId: "user-1",
      accountId: "acct-1",
      signalId: "signal-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
      symbol: "SHOP.TO",
      evidence: [{ code: "SETUP", passed: true }],
      score: { total: 82 },
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:signal-triggered:signal-1" },
      create: expect.objectContaining({
        eventType: "SIGNAL_TRIGGERED",
        signalId: "signal-1",
        payload: { evidence: [{ code: "SETUP", passed: true }], score: { total: 82 } },
      }),
      update: {},
    }));
  });

  it("records rejected signals with reason codes and shadow outcome", async () => {
    await journalSignalRejected({
      userId: "user-1",
      accountId: "acct-1",
      qualityDecisionId: "quality-1",
      signalId: "signal-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
      symbol: "SHOP.TO",
      reasonCodes: ["QUALITY_SCORE_BELOW_THRESHOLD"],
      evidence: [{ code: "SCORE", passed: false }],
      score: { total: 62 },
      shadowOutcome: { nextBarsMaxR: "0.7000" },
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:signal-rejected:quality-1" },
      create: expect.objectContaining({
        eventType: "SIGNAL_REJECTED",
        reasonCodes: ["QUALITY_SCORE_BELOW_THRESHOLD"],
        payload: {
          evidence: [{ code: "SCORE", passed: false }],
          score: { total: 62 },
          shadowOutcome: { nextBarsMaxR: "0.7000" },
        },
      }),
    }));
  });

  it("records planned trades with risk and plan snapshots", async () => {
    await journalTradePlanned({
      userId: "user-1",
      accountId: "acct-1",
      planId: "plan-1",
      tradeId: "trade-1",
      signalId: "signal-1",
      qualityDecisionId: "quality-1",
      riskDecisionId: "risk-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
      symbol: "SHOP.TO",
      riskDecision: { approvedQty: "100", riskAmount: "25.0000" },
      plan: { entry: { limitPrice: "12.5000" } },
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:trade-planned:plan-1" },
      create: expect.objectContaining({
        eventType: "TRADE_PLANNED",
        tradeId: "trade-1",
        payload: {
          riskDecision: { approvedQty: "100", riskAmount: "25.0000" },
          plan: { entry: { limitPrice: "12.5000" } },
        },
      }),
    }));
  });

  it("records rejected trades with stage, reason codes, and decision snapshots", async () => {
    await journalTradeRejected({
      userId: "user-1",
      accountId: "acct-1",
      qualityDecisionId: "quality-1",
      signalId: "signal-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
      symbol: "SHOP.TO",
      reasonCodes: ["RISK_DAILY_LOSS_LIMIT_EXCEEDED"],
      stage: "RISK",
      riskDecision: { outcome: "REJECT" },
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:trade-rejected:risk:quality-1" },
      create: expect.objectContaining({
        eventType: "TRADE_REJECTED",
        reasonCodes: ["RISK_DAILY_LOSS_LIMIT_EXCEEDED"],
        payload: { stage: "RISK", riskDecision: { outcome: "REJECT" }, planning: null },
      }),
    }));
  });

  it("records submitted, filled, and canceled order lifecycle entries", async () => {
    await journalOrderEvent({
      userId: "user-1",
      accountId: "acct-1",
      eventType: "ORDER_FILLED",
      orderId: "order-1",
      planId: "plan-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      order: { side: "BUY", qty: "100" },
      fill: { qty: "100", price: "12.5100", commission: "1.0000" },
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:order_filled:order-1" },
      create: expect.objectContaining({
        eventType: "ORDER_FILLED",
        payload: {
          order: { side: "BUY", qty: "100" },
          fill: { qty: "100", price: "12.5100", commission: "1.0000" },
        },
      }),
    }));
  });

  it("calculates planned-vs-actual, R, MAE/MFE, slippage, and hold time", () => {
    expect(calculateTradeJournalMetrics({
      plannedEntryPrice: "12.5000",
      plannedStopPrice: "12.2500",
      plannedTargetPrice: "13.0000",
      plannedRiskAmount: "25.0000",
      entryAvgPrice: "12.5100",
      exitAvgPrice: "13.0200",
      quantity: "100",
      entryCommission: "1.0000",
      exitCommission: "1.0000",
      mae: "-8.5000",
      mfe: "55.0000",
      openedAt: "2026-09-08T14:00:00.000Z",
      closedAt: "2026-09-08T15:30:30.000Z",
    })).toEqual({
      plannedRiskAmount: "25.0000",
      actualPnl: "49.0000",
      rMultiple: "1.9600",
      plannedVsActualEntrySlippage: "1.0000",
      plannedVsActualExitDelta: "2.0000",
      mae: "-8.5000",
      mfe: "55.0000",
      holdTimeSeconds: 5430,
    });
  });

  it("records completed trades with exit reason, fills, and metrics", async () => {
    const metrics = calculateTradeJournalMetrics({
      plannedEntryPrice: "12.5000",
      plannedStopPrice: "12.2500",
      plannedTargetPrice: "13.0000",
      plannedRiskAmount: "25.0000",
      entryAvgPrice: "12.5000",
      exitAvgPrice: "13.0000",
      quantity: "100",
    });

    await journalTradeCompleted({
      userId: "user-1",
      accountId: "acct-1",
      tradeId: "trade-1",
      planId: "plan-1",
      symbol: "SHOP.TO",
      exitReason: "target",
      fills: [{ id: "fill-entry" }, { id: "fill-exit" }],
      metrics,
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:trade-completed:trade-1" },
      create: expect.objectContaining({
        eventType: "TRADE_COMPLETED",
        payload: { exitReason: "target", fills: [{ id: "fill-entry" }, { id: "fill-exit" }], metrics },
      }),
    }));
  });

  it("records risk releases with normalized risk and cash amounts", async () => {
    await journalRiskReleased({
      userId: "user-1",
      accountId: "acct-1",
      reservationId: "reservation-1",
      tradeId: "trade-1",
      planId: "plan-1",
      symbol: "SHOP.TO",
      riskAmount: "25",
      cashAmount: "1250.5",
      reason: "trade-target",
      occurredAt: now,
    });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "journal:risk-released:reservation-1:trade-target" },
      create: expect.objectContaining({
        eventType: "RISK_RELEASED",
        payload: {
          reservationId: "reservation-1",
          riskAmount: "25.0000",
          cashAmount: "1250.5000",
          reason: "trade-target",
        },
      }),
    }));
  });
});
