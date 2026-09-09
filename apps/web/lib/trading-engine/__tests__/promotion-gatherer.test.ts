import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    tradeEpisode: { findMany: vi.fn() },
    dailyRiskState: { findMany: vi.fn() },
    qualityDecisionRecord: { findMany: vi.fn() },
    backtestRun: { findFirst: vi.fn() },
    engineKillSwitch: { count: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import { gatherPromotionEvidence } from "../promotion-gatherer";

const prismaMock = prisma as unknown as {
  tradeEpisode: { findMany: ReturnType<typeof vi.fn> };
  dailyRiskState: { findMany: ReturnType<typeof vi.fn> };
  qualityDecisionRecord: { findMany: ReturnType<typeof vi.fn> };
  backtestRun: { findFirst: ReturnType<typeof vi.fn> };
  engineKillSwitch: { count: ReturnType<typeof vi.fn> };
};

describe("gatherPromotionEvidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    
    prismaMock.qualityDecisionRecord.findMany.mockResolvedValue([
      { barTime: new Date("2026-09-01T10:00:00Z") },
      { barTime: new Date("2026-09-02T10:00:00Z") },
      { barTime: new Date("2026-09-02T11:00:00Z") }, // duplicate date should group
    ]);

    prismaMock.dailyRiskState.findMany.mockResolvedValue([
      { sessionId: "sess-1" },
      { sessionId: "sess-2" },
    ]);

    prismaMock.tradeEpisode.findMany.mockResolvedValue([
      { realizedPnl: "100.0000", createdAt: new Date() },
      { realizedPnl: "-40.0000", createdAt: new Date() },
    ]);

    prismaMock.backtestRun.findFirst.mockResolvedValue({
      metrics: { expectancy: "1.5", profitFactor: "2.0", maxDrawdown: "5.0" },
    });

    prismaMock.engineKillSwitch.count.mockResolvedValue(0);
  });

  it("gathers operational evidence from the database", async () => {
    const evidence = await gatherPromotionEvidence({
      accountId: "acct-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
    });

    expect(evidence).toMatchObject({
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
      replayGatePassed: true,
      liveShadowSessions: 2, // distinct dates
      paperSessions: 2,
      closedPaperTrades: 2,
      outOfSampleExpectancy: "30.0000", // (100 - 40) / 2 = 30
      profitFactor: "2.5000", // 100 / 40 = 2.5
      unresolvedIncidentCount: 0,
    });

    expect(prismaMock.qualityDecisionRecord.findMany).toHaveBeenCalledWith({
      where: { strategyVersionId: "strategy-1" },
      select: { barTime: true },
      distinct: ["barTime"],
    });

    expect(prismaMock.tradeEpisode.findMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1", status: "CLOSED" },
    });
  });

  it("handles empty database state gracefully", async () => {
    prismaMock.qualityDecisionRecord.findMany.mockResolvedValue([]);
    prismaMock.dailyRiskState.findMany.mockResolvedValue([]);
    prismaMock.tradeEpisode.findMany.mockResolvedValue([]);
    prismaMock.backtestRun.findFirst.mockResolvedValue(null);
    prismaMock.engineKillSwitch.count.mockResolvedValue(1);

    const evidence = await gatherPromotionEvidence({
      accountId: "acct-1",
      profileVersionId: "profile-1",
      strategyVersionId: "strategy-1",
    });

    expect(evidence).toMatchObject({
      replayGatePassed: false,
      liveShadowSessions: 0,
      paperSessions: 0,
      closedPaperTrades: 0,
      outOfSampleExpectancy: "0.0000",
      profitFactor: "0.0000",
      unresolvedIncidentCount: 1,
    });
  });
});
