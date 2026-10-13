import { Prisma } from "@prisma/client";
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
  recordEngineJournalEntry,
} from "@/lib/trading-engine/journal";

const prismaMock = prisma as unknown as {
  engineJournalEntry: { upsert: ReturnType<typeof vi.fn> };
};

const now = new Date("2026-09-08T15:00:00.000Z");

describe("engine journal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.engineJournalEntry.upsert.mockReset();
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

  it("retries a concurrent unique-key winner once with identical args and no update mutation", async () => {
    const input = {
      userId: "user-1",
      accountId: "acct-1",
      signalId: "signal-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
      symbol: "SHOP.TO",
      evidence: [{ code: "SETUP", passed: true }],
      score: { total: 82 },
      occurredAt: now,
    };
    const winner = {
      id: "journal-winner",
      idempotencyKey: "journal:signal-triggered:signal-1",
      eventType: "SIGNAL_TRIGGERED",
    };
    prismaMock.engineJournalEntry.upsert
      .mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Concurrent insert", {
        code: "P2002", clientVersion: "6.3.1",
      }))
      .mockResolvedValueOnce(winner);

    await expect(journalSignalTriggered(input)).resolves.toBe(winner);

    const calls = prismaMock.engineJournalEntry.upsert.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][0]).toBe(calls[0][0]);
    const expectedArgs = {
      where: { idempotencyKey: winner.idempotencyKey },
      create: {
        userId: input.userId,
        accountId: input.accountId,
        profileVersionId: input.profileVersionId,
        strategyVersionId: input.strategyVersionId,
        tradeId: null,
        signalId: input.signalId,
        qualityDecisionId: null,
        riskDecisionId: null,
        planId: null,
        idempotencyKey: winner.idempotencyKey,
        eventType: "SIGNAL_TRIGGERED",
        symbol: input.symbol,
        reasonCodes: [],
        payload: { evidence: input.evidence, score: input.score },
        occurredAt: now,
      },
      update: {},
      select: { id: true, idempotencyKey: true, eventType: true },
    };
    expect(calls[0][0]).toEqual(expectedArgs);
    expect(calls[1][0]).toEqual(expectedArgs);
  });

  it.each([
    ["repeated unique failure", new Prisma.PrismaClientKnownRequestError("Unique failure", {
      code: "P2002", clientVersion: "6.3.1",
    }), 2],
    ["non-unique Prisma failure", new Prisma.PrismaClientKnownRequestError("Foreign key failure", {
      code: "P2003", clientVersion: "6.3.1",
    }), 1],
    ["ordinary error", new Error("Persistence failure"), 1],
    ["P2002 lookalike", { code: "P2002" }, 1],
  ] as const)("propagates %s without unbounded retries", async (_label, error, attempts) => {
    prismaMock.engineJournalEntry.upsert.mockRejectedValue(error);

    await expect(recordEngineJournalEntry({
      userId: "user-1",
      accountId: "acct-1",
      idempotencyKey: "journal:signal-triggered:signal-1",
      eventType: "SIGNAL_TRIGGERED",
      occurredAt: now,
      payload: {},
    })).rejects.toBe(error);

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledTimes(attempts);
  });

  it("propagates a different error from the retry without another attempt", async () => {
    const retryError = new Error("Retry failed");
    prismaMock.engineJournalEntry.upsert
      .mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Concurrent insert", {
        code: "P2002", clientVersion: "6.3.1",
      }))
      .mockRejectedValueOnce(retryError);

    await expect(recordEngineJournalEntry({
      userId: "user-1",
      accountId: "acct-1",
      idempotencyKey: "journal:signal-triggered:signal-1",
      eventType: "SIGNAL_TRIGGERED",
      occurredAt: now,
      payload: {},
    })).rejects.toBe(retryError);

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledTimes(2);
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
