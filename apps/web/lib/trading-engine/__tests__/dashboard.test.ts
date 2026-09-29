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
import { getEngineDashboardStatus } from "../dashboard";

const prismaMock = vi.mocked(prisma);
const workerStatusMock = getExecutionPlaneWorkerStatus as ReturnType<typeof vi.fn>;
const permissionsMock = getEngineExecutionPermissions as ReturnType<typeof vi.fn>;
const killSwitchCountMock = prismaMock.engineKillSwitch.count as ReturnType<typeof vi.fn>;
const reservationCountMock = prismaMock.riskReservation.count as ReturnType<typeof vi.fn>;
const reservationAggregateMock = prismaMock.riskReservation.aggregate as ReturnType<typeof vi.fn>;
const dailyRiskFindManyMock = prismaMock.dailyRiskState.findMany as ReturnType<typeof vi.fn>;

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
