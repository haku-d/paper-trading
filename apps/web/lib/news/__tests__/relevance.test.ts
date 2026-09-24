import { describe, expect, it } from "vitest";
import { scoreNewsRelevance } from "@/lib/news/classify/relevance";

const now = new Date("2026-09-24T12:00:00.000Z");

describe("scoreNewsRelevance", () => {
  it("scores a fresh company-specific Reuters article highly", () => {
    const score = scoreNewsRelevance({
      providerKey: "reuters",
      sectors: ["ai", "semiconductor"],
      instruments: [
        { symbol: "NVDA", name: "NVIDIA", confidence: 0.95, matchReason: "ticker_exact" },
      ],
      publishedAt: new Date("2026-09-24T11:30:00.000Z"),
      now,
    });

    expect(score).toBeGreaterThan(0.9);
    expect(score).toBeLessThanOrEqual(1);
  });

  it("scores broad commodity articles lower than company-specific articles", () => {
    const broadCommodity = scoreNewsRelevance({
      providerKey: "yahoo",
      sectors: ["gold"],
      instruments: [
        { symbol: "GLD", name: "SPDR Gold Shares", confidence: 0.45, matchReason: "sector_default" },
      ],
      publishedAt: new Date("2026-09-24T11:30:00.000Z"),
      now,
    });
    const companySpecific = scoreNewsRelevance({
      providerKey: "yahoo",
      sectors: ["ai", "semiconductor"],
      instruments: [
        { symbol: "NVDA", name: "NVIDIA", confidence: 0.95, matchReason: "ticker_exact" },
      ],
      publishedAt: new Date("2026-09-24T11:30:00.000Z"),
      now,
    });

    expect(broadCommodity).toBeLessThan(companySpecific);
  });

  it("scores stale articles lower than fresh articles", () => {
    const fresh = scoreNewsRelevance({
      providerKey: "trading-economics",
      sectors: ["oil"],
      instruments: [
        { symbol: "USO", name: "United States Oil Fund", confidence: 0.45, matchReason: "sector_default" },
      ],
      publishedAt: new Date("2026-09-24T11:00:00.000Z"),
      now,
    });
    const stale = scoreNewsRelevance({
      providerKey: "trading-economics",
      sectors: ["oil"],
      instruments: [
        { symbol: "USO", name: "United States Oil Fund", confidence: 0.45, matchReason: "sector_default" },
      ],
      publishedAt: new Date("2026-09-20T12:00:00.000Z"),
      now,
    });

    expect(stale).toBeLessThan(fresh);
  });

  it("clamps high scores at 1", () => {
    const score = scoreNewsRelevance({
      providerKey: "reuters",
      sectors: ["oil", "gold", "ai", "semiconductor"],
      instruments: [
        { symbol: "NVDA", name: "NVIDIA", confidence: 1, matchReason: "provider_symbol" },
      ],
      publishedAt: now,
      now,
    });

    expect(score).toBe(1);
  });

  it("gives undated articles only a small recency boost", () => {
    const undated = scoreNewsRelevance({
      providerKey: "gurufocus",
      sectors: ["ai"],
      instruments: [],
      now,
    });
    const fresh = scoreNewsRelevance({
      providerKey: "gurufocus",
      sectors: ["ai"],
      instruments: [],
      publishedAt: now,
      now,
    });

    expect(undated).toBeLessThan(fresh);
  });
});
