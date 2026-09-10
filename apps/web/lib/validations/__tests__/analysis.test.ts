import { describe, expect, it } from "vitest";
import {
  AnalyzeStockRequestSchema,
  AnalyzeStockResponseSchema,
  AnalyzeStocksBatchRequestSchema,
  EntryPlannerSchema,
} from "@/lib/validations/analysis";

const validPlanner = {
  direction: "long" as const,
  entryPrice: 200,
  targetProfitPercent: 10,
  maxLossPercent: 5,
  targetPrice: 220,
  stopLossPrice: 190,
  riskRewardRatio: 2,
};

const validAnalysis = {
  symbol: "AAPL",
  generatedAt: "2026-08-31T12:00:00.000Z",
  recommendation: "bullish" as const,
  confidence: "medium" as const,
  summary: "Momentum is improving, but wait for confirmation.",
  technicalSetup: ["Price is above the recent support zone."],
  newsSummary: ["Recent headlines are neutral to positive."],
  keyLevels: {
    support: [190, 185],
    resistance: [220, 230],
  },
  entryConsiderations: ["Consider entries near support, not after a large gap."],
  riskManagement: ["Use a predefined stop and position size."],
  warnings: ["This is not financial advice."],
  disclaimer: "Educational analysis only, not financial advice.",
};

describe("analysis validation schemas", () => {
  it("normalizes symbols and applies default range and interval", () => {
    const result = AnalyzeStockRequestSchema.parse({ symbol: " aapl " });

    expect(result).toMatchObject({
      symbol: "AAPL",
      range: "1mo",
      interval: "5m",
    });
  });

  it("accepts a complete analysis request with planner context", () => {
    const result = AnalyzeStockRequestSchema.safeParse({
      symbol: "msft",
      range: "5d",
      interval: "15m",
      planner: validPlanner,
    });

    expect(result.success).toBe(true);
    expect(result.success && result.data.symbol).toBe("MSFT");
  });

  it("normalizes and deduplicates batch analysis symbols", () => {
    const result = AnalyzeStocksBatchRequestSchema.parse({
      symbols: ["shop.to", " SHOP.TO ", "cnq.to"],
    });

    expect(result).toMatchObject({
      symbols: ["SHOP.TO", "CNQ.TO"],
      range: "1mo",
      interval: "5m",
    });
  });

  it("rejects empty and oversized batch analysis requests", () => {
    expect(AnalyzeStocksBatchRequestSchema.safeParse({ symbols: [] }).success).toBe(false);
    expect(AnalyzeStocksBatchRequestSchema.safeParse({
      symbols: Array.from({ length: 101 }, (_, index) => `T${index}.TO`),
    }).success).toBe(false);
  });

  it("accepts supported chart bar intervals", () => {
    for (const interval of ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h", "1d", "5d", "1wk", "1mo", "3mo"]) {
      expect(AnalyzeStockRequestSchema.safeParse({ symbol: "AAPL", interval }).success).toBe(true);
    }
  });

  it("rejects unsupported range and interval values", () => {
    expect(AnalyzeStockRequestSchema.safeParse({
      symbol: "AAPL",
      range: "1y",
    }).success).toBe(false);

    expect(AnalyzeStockRequestSchema.safeParse({
      symbol: "AAPL",
      range: "30d",
    }).success).toBe(false);

    expect(AnalyzeStockRequestSchema.safeParse({
      symbol: "AAPL",
      interval: "4h",
    }).success).toBe(false);
  });

  it("rejects invalid planner numeric values", () => {
    expect(EntryPlannerSchema.safeParse({
      ...validPlanner,
      entryPrice: -200,
    }).success).toBe(false);

    expect(EntryPlannerSchema.safeParse({
      ...validPlanner,
      maxLossPercent: 0,
    }).success).toBe(false);
  });

  it("rejects planner levels that do not match long or short direction", () => {
    expect(EntryPlannerSchema.safeParse({
      ...validPlanner,
      stopLossPrice: 205,
    }).success).toBe(false);

    expect(EntryPlannerSchema.safeParse({
      ...validPlanner,
      direction: "short",
      targetPrice: 220,
      stopLossPrice: 190,
    }).success).toBe(false);
  });

  it("accepts the structured AI analysis response shape", () => {
    const result = AnalyzeStockResponseSchema.safeParse(validAnalysis);

    expect(result.success).toBe(true);
  });

  it("normalizes common AI response variants", () => {
    const result = AnalyzeStockResponseSchema.parse({
      ...validAnalysis,
      generatedAt: "2026-08-31 12:00:00 UTC",
      recommendation: "buy",
      confidence: "moderate",
      technicalSetup: "Holding support.\n- Momentum is improving.",
      newsSummary: null,
      keyLevels: {
        support: ["$190.00", { price: "185" }],
        resistance: ["220.50"],
      },
      extraModelField: "ignored",
    });

    expect(result).toMatchObject({
      generatedAt: "2026-08-31T12:00:00.000Z",
      recommendation: "bullish",
      confidence: "medium",
      technicalSetup: ["Holding support.", "Momentum is improving."],
      newsSummary: [],
      keyLevels: {
        support: [190, 185],
        resistance: [220.5],
      },
    });
    expect("extraModelField" in result).toBe(false);
  });

  it("rejects incomplete or malformed AI analysis responses", () => {
    expect(AnalyzeStockResponseSchema.safeParse({
      ...validAnalysis,
      recommendation: "aggressively bullish",
    }).success).toBe(false);

    expect(AnalyzeStockResponseSchema.safeParse({
      ...validAnalysis,
      keyLevels: { support: [-1], resistance: [220] },
    }).success).toBe(false);

    expect(AnalyzeStockResponseSchema.safeParse({
      ...validAnalysis,
      disclaimer: "   ",
    }).success).toBe(false);
  });
});
