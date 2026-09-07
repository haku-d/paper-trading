import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tradingEngineAnalysis: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { prisma } from "@/lib/db";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  tradingEngineAnalysis: {
    findMany: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
  };
};

describe("GET /api/v1/trade/activity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/trade/activity"));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns summary counts across all matching decisions, not just the capped feed", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1" });
    prismaMock.tradingEngineAnalysis.findMany.mockResolvedValue([
      {
        id: "analysis-1",
        symbol: "SHOP.TO",
        strategyVersion: "rules-v1",
        barTime: new Date("2026-09-04T14:30:00.000Z"),
        generatedAt: new Date("2026-09-04T14:31:00.000Z"),
        quoteUpdatedAt: null,
        recommendation: "bullish",
        confidence: "medium",
        qualityPassed: true,
        qualityReasons: [],
        score: 82,
        analysis: {
          summary: "Momentum is constructive.",
          technicalSetup: ["PASS momentum"],
          entryConsiderations: ["Watch pullback"],
          riskManagement: ["Use stop"],
          warnings: [],
        },
        inputSummary: { request: { interval: "5m" } },
      },
    ]);
    prismaMock.tradingEngineAnalysis.count
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce(30);

    const res = await GET(new Request("http://localhost/api/v1/trade/activity?limit=25"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(prismaMock.tradingEngineAnalysis.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 25,
        where: {
          userId: "user-1",
          OR: [{ accountId: "acct-1" }, { accountId: null }],
        },
      }),
    );
    expect(prismaMock.tradingEngineAnalysis.count).toHaveBeenNthCalledWith(1, {
      where: {
        userId: "user-1",
        OR: [{ accountId: "acct-1" }, { accountId: null }],
      },
    });
    expect(prismaMock.tradingEngineAnalysis.count).toHaveBeenNthCalledWith(2, {
      where: {
        userId: "user-1",
        OR: [{ accountId: "acct-1" }, { accountId: null }],
        qualityPassed: true,
      },
    });
    expect(body.summary).toEqual({ decisions: 42, passed: 30, rejected: 12 });
    expect(body.events).toHaveLength(1);
  });
});
