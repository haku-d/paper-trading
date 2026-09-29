import { Decimal } from "@prisma/client/runtime/library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINE_DAILY_LOSS_LIMIT_EXCEEDED } from "../daily-loss-monitor";

vi.mock("@/lib/db", () => ({
  prisma: {
    engineKillSwitch: { count: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    riskReservation: { count: vi.fn(), aggregate: vi.fn() },
    dailyRiskState: { findMany: vi.fn() },
    universeMembership: { count: vi.fn() },
    scannerDecision: { count: vi.fn() },
    setupSignalRecord: { count: vi.fn() },
    qualityDecisionRecord: { count: vi.fn(), findMany: vi.fn() },
    riskDecisionRecord: { count: vi.fn() },
    tradePlanRecord: { count: vi.fn() },
    order: { count: vi.fn() },
    tradeEpisode: { count: vi.fn(), findMany: vi.fn() },
    engineJournalEntry: { count: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("@/worker/execution-plane", () => ({
  getExecutionPlaneWorkerStatus: vi.fn(),
}));

vi.mock("@/lib/trading-engine/risk-reservations", () => ({
  getEngineExecutionPermissions: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { getExecutionPlaneWorkerStatus } from "@/worker/execution-plane";
import { getEngineExecutionPermissions } from "../risk-reservations";
import { getEngineDashboardStatus, listEngineDecisions } from "../dashboard";

const prismaMock = vi.mocked(prisma);
const workerStatusMock = getExecutionPlaneWorkerStatus as ReturnType<typeof vi.fn>;
const permissionsMock = getEngineExecutionPermissions as ReturnType<typeof vi.fn>;
const killSwitchCountMock = prismaMock.engineKillSwitch.count as ReturnType<typeof vi.fn>;
const reservationCountMock = prismaMock.riskReservation.count as ReturnType<typeof vi.fn>;
const reservationAggregateMock = prismaMock.riskReservation.aggregate as ReturnType<typeof vi.fn>;
const dailyRiskFindManyMock = prismaMock.dailyRiskState.findMany as ReturnType<typeof vi.fn>;
const qualityDecisionCountMock = prismaMock.qualityDecisionRecord.count as ReturnType<typeof vi.fn>;
const qualityDecisionFindManyMock = prismaMock.qualityDecisionRecord.findMany as ReturnType<typeof vi.fn>;

describe("getEngineDashboardStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workerStatusMock.mockReturnValue({
      running: true,
      config: { autonomousPaperEngine: true },
      processId: 123,
      startedAt: "2026-01-15T14:30:00.000Z",
    });
    permissionsMock.mockResolvedValue({
      entriesAllowed: true,
      entryCancellationAllowed: true,
      exitProtectionAllowed: true,
      reasonCodes: [],
    });
    killSwitchCountMock.mockResolvedValue(0);
    reservationCountMock.mockResolvedValue(0);
    reservationAggregateMock.mockResolvedValue({ _sum: { riskAmount: null, cashAmount: null } });
    dailyRiskFindManyMock.mockResolvedValue([]);
  });

  it("exposes daily-loss halt reason through engine health", async () => {
    permissionsMock.mockResolvedValue({
      entriesAllowed: false,
      entryCancellationAllowed: true,
      exitProtectionAllowed: true,
      reasonCodes: [ENGINE_DAILY_LOSS_LIMIT_EXCEEDED],
    });
    killSwitchCountMock.mockResolvedValue(1);
    dailyRiskFindManyMock.mockResolvedValue([{ 
      sessionId: "session-1",
      realizedPnl: new Decimal("-2000.0000"),
      openRiskAmount: new Decimal("0.0000"),
      grossExposureAmount: new Decimal("0.0000"),
      consecutiveLosses: 1,
      entriesApproved: 0,
      entriesRejected: 1,
      locked: true,
      lockReason: ENGINE_DAILY_LOSS_LIMIT_EXCEEDED,
    }]);

    const status = await getEngineDashboardStatus({ account: { id: "acct-1", mode: "SANDBOX" } });

    expect(status.health).toMatchObject({
      status: "PAUSED",
      entriesAllowed: false,
      exitProtectionAllowed: true,
      reasonCodes: [ENGINE_DAILY_LOSS_LIMIT_EXCEEDED],
    });
    expect(status.risk).toMatchObject({
      dayRealizedPnl: "-2000.0000",
      locked: true,
      lockReason: ENGINE_DAILY_LOSS_LIMIT_EXCEEDED,
    });
  });
});

describe("listEngineDecisions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    qualityDecisionCountMock.mockResolvedValue(1);
  });

  it("returns downstream risk and entry plan state for chart-signal decisions", async () => {
    qualityDecisionFindManyMock.mockResolvedValue([
      {
        id: "quality-1",
        signalId: "signal-1",
        scoreCardId: "score-1",
        profileVersionId: "profile-1",
        strategyVersionId: "strategy-1",
        outcome: "PASS",
        symbol: "USA.TO",
        barTime: new Date("2026-09-29T15:00:00.000Z"),
        decidedAt: new Date("2026-09-29T15:00:00.000Z"),
        reasonCodes: [],
        inputSnapshot: {},
        signal: {
          setup: "VWAP_RECLAIM",
          direction: "LONG",
          state: "TRIGGERED",
          triggerPrice: new Decimal("10.1234"),
          invalidationPrice: new Decimal("9.5000"),
          targetPrice: new Decimal("11.2500"),
          evidence: { markerId: "vwap_reclaim" },
          reasonCodes: [],
        },
        scoreCard: {
          total: 100,
          factors: { momentum: 1 },
        },
        riskDecisions: [
          {
            id: "risk-1",
            outcome: "APPROVE",
            reasonCodes: [],
            decidedAt: new Date("2026-09-29T15:00:03.000Z"),
          },
        ],
        tradePlans: [
          {
            id: "plan-1",
            status: "PLANNED",
            createdAt: new Date("2026-09-29T15:00:04.000Z"),
            orderLegs: [{ role: "ENTRY", orderId: "order-1" }],
          },
        ],
      },
    ]);

    const result = await listEngineDecisions({ accountId: "acct-1" });

    expect(qualityDecisionFindManyMock).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        riskDecisions: expect.objectContaining({ where: { accountId: "acct-1" } }),
        tradePlans: expect.objectContaining({ where: { accountId: "acct-1" } }),
      }),
    }));
    expect(result.data[0]).toMatchObject({
      signal: { setup: "VWAP_RECLAIM", triggerPrice: "10.1234" },
      scoreCard: { total: 100 },
      riskDecision: { id: "risk-1", outcome: "APPROVE" },
      tradePlan: { id: "plan-1", status: "PLANNED", entryOrderId: "order-1" },
    });
  });
});
