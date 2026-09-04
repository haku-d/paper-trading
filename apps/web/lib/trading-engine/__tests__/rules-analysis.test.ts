import { describe, expect, it } from "vitest";
import {
  calculateTechnicalFeatures,
  detectSetups,
  generateRulesBasedStockAnalysis,
  generateRulesBasedStockAnalysisWithEvidence,
  runMomentumScanner,
} from "@/lib/trading-engine/rules-analysis";
import { type Bar, type Quote } from "@/lib/market-data/types";

const now = new Date("2026-08-31T14:05:00.000Z");

const quote: Quote = {
  symbol: "SHOP.TO",
  shortName: "Shopify",
  longName: "Shopify Inc.",
  price: 12.6,
  previousClose: 12,
  change: 0.6,
  changePercent: 5,
  open: 11.9,
  high: 12.7,
  low: 11.8,
  volume: 2_000_000,
  bidPrice: 12.595,
  askPrice: 12.605,
  fiftyTwoWeekHigh: 14,
  currency: "CAD",
  exchange: "TSX",
  exchangeName: "Toronto Stock Exchange",
  marketState: "REGULAR",
  instrumentType: "EQUITY",
  updatedAt: "2026-08-31T14:04:00.000Z",
};

function makeMomentumBars(anchor = now): Bar[] {
  const latestTime = Math.floor(anchor.getTime() / 1000);

  return Array.from({ length: 60 }, (_, index) => {
    const close = index < 59 ? 10 + index * 0.035 : 12.6;
    return {
      time: latestTime - (59 - index) * 300,
      open: close - 0.04,
      high: index === 59 ? close + 0.02 : close + 0.06,
      low: close - 0.08,
      close,
      volume: index < 58 ? 100_000 : index === 58 ? 120_000 : 300_000,
    };
  });
}

function makeDailyBars(): Bar[] {
  return Array.from({ length: 20 }, (_, index) => ({
    time: Date.parse(`2026-08-${String(index + 1).padStart(2, "0")}T20:00:00.000Z`) / 1000,
    open: 12,
    high: 13,
    low: 11.5,
    close: 12.6,
    volume: 400_000,
  }));
}

function makeTwoSessionBars(): Bar[] {
  return [
    { time: Date.parse("2026-08-28T14:00:00.000Z") / 1000, open: 11.8, high: 12.1, low: 11.6, close: 12, volume: 100_000 },
    { time: Date.parse("2026-08-28T14:05:00.000Z") / 1000, open: 12, high: 12.3, low: 11.7, close: 12.2, volume: 110_000 },
    { time: Date.parse("2026-08-31T13:55:00.000Z") / 1000, open: 12.3, high: 12.4, low: 12.2, close: 12.35, volume: 120_000 },
    { time: Date.parse("2026-08-31T14:00:00.000Z") / 1000, open: 12.35, high: 12.5, low: 12.3, close: 12.45, volume: 130_000 },
    { time: Date.parse("2026-08-31T14:05:00.000Z") / 1000, open: 12.45, high: 12.7, low: 12.4, close: 12.6, volume: 300_000 },
  ];
}

describe("rules-based trading analysis", () => {
  it("passes Momentum Scanner A when RVOL, VWAP, EMA stack, daily change, and volume rules align", () => {
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, quote);

    expect(features).not.toBeNull();
    const hit = runMomentumScanner(features!, quote);

    expect(hit.passed).toBe(true);
    expect(hit.reasons).toContain("RVOL is at least 1.5");
    expect(hit.evidence.rvol).toBeGreaterThanOrEqual(1.5);
  });

  it("calculates prior-session levels without using the current session", () => {
    const features = calculateTechnicalFeatures(makeTwoSessionBars(), quote);

    expect(features?.priorSessionHigh).toBe(12.3);
    expect(features?.priorSessionLow).toBe(11.6);
  });

  it("detects a breakout setup from the latest closed bar", () => {
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, quote);

    const breakout = detectSetups(features!).find((signal) => signal.setup === "breakout");

    expect(breakout).toMatchObject({ state: "triggered" });
    expect(breakout?.reasons).toContain("Close broke above prior range high");
  });

  it("does not use the latest bar high as its own breakout threshold", () => {
    const bars: Bar[] = [
      { time: 1, open: 10, high: 10.2, low: 9.9, close: 10.1, volume: 100_000 },
      { time: 2, open: 10.1, high: 10.4, low: 10, close: 10.3, volume: 110_000 },
      { time: 3, open: 10.3, high: 10.5, low: 10.2, close: 10.4, volume: 120_000 },
      { time: 4, open: 10.4, high: 12, low: 10.35, close: 11.5, volume: 300_000 },
    ];

    const features = calculateTechnicalFeatures(bars, quote);
    const breakout = detectSetups(features!).find((signal) => signal.setup === "breakout");

    expect(features?.priorHigh).toBe(10.5);
    expect(breakout?.evidence.priorHigh).toBe(10.5);
    expect(breakout?.state).toBe("triggered");
  });

  it("returns structured decision evidence for persistence without changing the public analysis shape", () => {
    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(result.analysis.symbol).toBe("SHOP.TO");
    expect(result.decisionEvidence.mandate).toMatchObject({ passed: true });
    expect(result.decisionEvidence.dataQuality).toMatchObject({ passed: true });
    expect(result.decisionEvidence.scannerHits.map((hit) => hit.scanner)).toEqual([
      "momentum",
      "breakout_candidate",
    ]);
    expect(result.decisionEvidence.setupSignals.map((signal) => signal.setup)).toContain("breakout");
    expect(result.decisionEvidence.quality?.scoreCard?.total).toEqual(expect.any(Number));
  });

  it("returns the existing analysis response shape without using AI credentials", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis).toMatchObject({
      symbol: "SHOP.TO",
      generatedAt: "2026-08-31T14:05:00.000Z",
      recommendation: "bullish",
      confidence: expect.stringMatching(/medium|high/),
      keyLevels: {
        support: expect.any(Array),
        resistance: expect.any(Array),
      },
    });
    expect(analysis.technicalSetup.some((line) => line.startsWith("PASS momentum"))).toBe(true);
    expect(analysis.riskManagement).toContain(
      "This analysis is shadow-only: it does not reserve risk, create trade plans, or place orders.",
    );
  });

  it("rejects symbols outside the confirmed TSX/CAD/common-share mandate", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "AAPL",
      quote: { ...quote, symbol: "AAPL", currency: "USD", exchange: "NASDAQ", exchangeName: "NasdaqGS" },
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.recommendation).toBe("neutral");
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/^MANDATE FAIL/));
    expect(analysis.warnings).toContain("Mandate eligibility failed; do not use this output as a trade decision.");
  });

  it("rejects mandate-ineligible price and liquidity", () => {
    const thinDailyBars = makeDailyBars().map((bar) => ({ ...bar, close: 2.5, volume: 100_000 }));
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote: { ...quote, price: 2.5, previousClose: 2.4, currency: "CAD" },
      bars: makeMomentumBars(),
      dailyBars: thinDailyBars,
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.recommendation).toBe("neutral");
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/Price is outside CAD 3–30 mandate range/));
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/ADV20 is below 300K/));
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/Median dollar volume is below CAD 5M/));
  });

  it("rejects short planner direction under the long-only mandate", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "short",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 12,
        stopLossPrice: 12.9,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.recommendation).toBe("neutral");
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/Short planner direction is not allowed by mandate/));
  });

  it("fails closed when no bars are available", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: [],
      news: [],
      now,
    });

    expect(analysis.recommendation).toBe("neutral");
    expect(analysis.confidence).toBe("low");
    expect(analysis.entryConsiderations).toContain("Wait for validated market data before planning an entry.");
  });

  it("fails closed when quote data is stale", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote: { ...quote, updatedAt: "2026-08-31T13:00:00.000Z" },
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.recommendation).toBe("neutral");
    expect(analysis.confidence).toBe("low");
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/^DATA FAIL/));
    expect(analysis.warnings).toContain("Data quality failed; do not use this output as a trade decision.");
  });

  it("rejects quality when the current spread is too wide", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote: { ...quote, bidPrice: 12.5, askPrice: 12.7 },
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.riskManagement[0]).toContain("Current spread is above 75 bps");
    expect(analysis.warnings).toContain("Quality gate did not approve this setup for trading.");
  });

  it("rejects quality when the planner chases more than one ATR", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 13.2,
        targetProfitPercent: 4.6,
        maxLossPercent: 2.3,
        targetPrice: 13.8,
        stopLossPrice: 12.9,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.riskManagement[0]).toContain("Proposed entry chases more than 1.0 ATR from the latest close");
  });

  it("rejects quality outside the configured entry window", () => {
    const afterEntryWindow = new Date("2026-08-31T19:35:00.000Z");
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote: { ...quote, updatedAt: "2026-08-31T19:34:00.000Z" },
      bars: makeMomentumBars(afterEntryWindow),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now: afterEntryWindow,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.riskManagement[0]).toContain("Entry window is closed");
  });

  it("rejects duplicate signals for the same symbol, bar, and strategy version", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      hardGateContext: { hasDuplicateSignal: true },
      now,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.riskManagement[0]).toContain("Duplicate signal already exists");
  });

  it("rejects symbols inside the cooldown window", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      hardGateContext: { isInCooldown: true },
      now,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.riskManagement[0]).toContain("Symbol is still inside the post-signal cooldown window");
  });

  it("rejects symbols that already have an open position or active entry", () => {
    const analysis = generateRulesBasedStockAnalysis({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      hardGateContext: { hasOpenPosition: true, hasActivePlanOrEntry: true },
      now,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.riskManagement[0]).toContain("Symbol already has an open position");
    expect(analysis.riskManagement[0]).toContain("Symbol already has an active entry order or plan");
  });
});
