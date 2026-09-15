import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  __testing,
  gatherShadowForwardEvidence,
  type GatherShadowForwardEvidenceDeps,
} from "@/lib/trading-engine/shadow-forward-gatherer";
import type { Bar } from "@/lib/market-data/types";

function makeBars(startSeconds: number, closes: number[]): Bar[] {
  return closes.map((close, index) => ({
    time: startSeconds + index * 300,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 10_000,
  }));
}

function analysisRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "analysis-1",
    symbol: "SHOP.TO",
    strategyVersion: "rules-mvp-1",
    barTime: new Date(1_700_000_000 * 1000),
    generatedAt: new Date((1_700_000_000 + 10) * 1000),
    recommendation: "bullish",
    qualityPassed: true,
    score: 75,
    inputSummary: {
      tradingProfile: {
        profileVersionId: "profile-v18",
      },
    },
    ...overrides,
  };
}

describe("gatherShadowForwardEvidence", () => {
  let findMany: (args: unknown) => Promise<ReturnType<typeof analysisRow>[]>;
  let getBars: (symbol: string, interval: string, range: string) => Promise<{ bars: Bar[] }>;
  let findManyMock: ReturnType<typeof vi.fn>;
  let getBarsMock: ReturnType<typeof vi.fn>;
  let deps: GatherShadowForwardEvidenceDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    findManyMock = vi.fn();
    getBarsMock = vi.fn();
    findMany = findManyMock as unknown as typeof findMany;
    getBars = getBarsMock as unknown as typeof getBars;
    deps = {
      prisma: {
        tradingEngineAnalysis: { findMany },
      },
      marketDataService: { getBars },
    };
  });

  it("queries quality-passed shadow decisions and evaluates their forward outcomes", async () => {
    findManyMock.mockResolvedValue([analysisRow()]);
    getBarsMock.mockResolvedValue({ bars: makeBars(1_700_000_000, [10.0, 10.5, 10.71]) });

    const evidence = await gatherShadowForwardEvidence({
      userId: "user-1",
      accountId: "acct-1",
      strategyVersion: "rules-mvp-1",
      from: "2026-09-01",
      to: "2026-09-30",
      horizons: [1],
    }, deps);

    expect(findManyMock).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        accountId: "acct-1",
        strategyVersion: "rules-mvp-1",
        qualityPassed: true,
        barTime: {
          gte: new Date("2026-09-01T00:00:00.000Z"),
          lte: new Date("2026-09-30T23:59:59.999Z"),
        },
      },
      orderBy: [{ barTime: "asc" }, { symbol: "asc" }],
    });
    expect(getBarsMock).toHaveBeenCalledWith("SHOP.TO", "5m", "60d");
    expect(evidence.readyRowsCount).toBe(1);
    expect(evidence.rows[0]).toMatchObject({ decisionId: "analysis-1", returnPct: "2.0000" });
  });

  it("can include rejected decisions when quality=all", async () => {
    findManyMock.mockResolvedValue([analysisRow({ qualityPassed: false })]);
    getBarsMock.mockResolvedValue({ bars: makeBars(1_700_000_000, [10.0, 10.1, 10.2]) });

    await gatherShadowForwardEvidence({
      userId: "user-1",
      strategyVersion: "rules-mvp-1",
      quality: "all",
      horizons: [1],
    }, deps);

    expect(findManyMock.mock.calls[0][0].where).not.toHaveProperty("qualityPassed");
  });

  it("filters by profile version after reading profile metadata from inputSummary", async () => {
    findManyMock.mockResolvedValue([
      analysisRow({ id: "keep", symbol: "A.TO", inputSummary: { tradingProfile: { profileVersionId: "profile-v18" } } }),
      analysisRow({ id: "drop", symbol: "B.TO", inputSummary: { tradingProfile: { profileVersionId: "profile-v17" } } }),
    ]);
    getBarsMock.mockResolvedValue({ bars: makeBars(1_700_000_000, [10.0, 10.0, 10.2]) });

    const evidence = await gatherShadowForwardEvidence({
      userId: "user-1",
      strategyVersion: "rules-mvp-1",
      profileVersionId: "profile-v18",
      horizons: [1],
    }, deps);

    expect(getBarsMock).toHaveBeenCalledTimes(1);
    expect(getBarsMock).toHaveBeenCalledWith("A.TO", "5m", "60d");
    expect(evidence.decisionsCount).toBe(1);
    expect(evidence.rows[0].decisionId).toBe("keep");
  });

  it("extracts profileVersionId defensively", () => {
    expect(__testing.profileVersionIdFromInputSummary({ tradingProfile: { profileVersionId: "pv-1" } })).toBe("pv-1");
    expect(__testing.profileVersionIdFromInputSummary({ tradingProfile: {} })).toBeNull();
    expect(__testing.profileVersionIdFromInputSummary(null)).toBeNull();
  });
});
