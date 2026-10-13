import { describe, expect, it } from "vitest";
import {
  calculateTechnicalFeatures,
  deriveDefaultEntryPlanner,
  detectSetups,
  generateRulesBasedStockAnalysis,
  generateRulesBasedStockAnalysisWithEvidence,
  QUALITY_REJECTION_REASONS,
  runMomentumScanner,
} from "@/lib/trading-engine/rules-analysis";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2, type TradingProfileSnapshot } from "@/lib/trading-engine/trading-profile";
import { type Bar, type Quote } from "@/lib/market-data/types";

const now = new Date("2026-08-31T14:05:00.000Z");

it("derives a planner from full v2 quality thresholds without falling back to v1", () => {
  const profile = { ...DEFAULT_TRADING_PROFILE_V2, quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minRewardRisk: 3 } };
  expect(deriveDefaultEntryPlanner(makeMomentumBars(), quote, profile)?.riskRewardRatio).toBe(3);
});

it("rejects malformed v2 in shared rules analysis instead of defaulting to v1", () => {
  expect(() => generateRulesBasedStockAnalysisWithEvidence({
    symbol: quote.symbol, quote, bars: makeMomentumBars(), news: [], now,
    tradingProfile: { ...DEFAULT_TRADING_PROFILE_V2, risk: { ...DEFAULT_TRADING_PROFILE_V2.risk, absoluteRiskPerTradeCad: 0 } },
  })).toThrow();
});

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

function makeTradingProfile(overrides: Partial<TradingProfileSnapshot> = {}): TradingProfileSnapshot {
  return {
    ...DEFAULT_TRADING_PROFILE,
    profileVersionId: "test-profile.v1",
    ...overrides,
  };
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

function makeBullishPatternReclaimBars(anchor = now): Bar[] {
  const latestTime = Math.floor(anchor.getTime() / 1000);
  const bars = Array.from({ length: 53 }, (_, index) => {
    const close = 12.4 - index * 0.01;
    return {
      time: latestTime - (59 - index) * 300,
      open: close + 0.02,
      high: close + 0.05,
      low: close - 0.05,
      close,
      volume: 100_000,
    };
  });

  return [
    ...bars,
    { time: latestTime - 6 * 300, open: 11.9, high: 11.95, low: 11.65, close: 11.7, volume: 100_000 },
    { time: latestTime - 5 * 300, open: 11.7, high: 11.75, low: 11.45, close: 11.5, volume: 100_000 },
    { time: latestTime - 4 * 300, open: 11.5, high: 11.55, low: 11.25, close: 11.3, volume: 100_000 },
    { time: latestTime - 3 * 300, open: 11.3, high: 11.35, low: 11.05, close: 11.1, volume: 100_000 },
    { time: latestTime - 2 * 300, open: 11.1, high: 11.15, low: 10.85, close: 10.9, volume: 100_000 },
    { time: latestTime - 300, open: 11.05, high: 11.1, low: 10.75, close: 10.85, volume: 120_000 },
    { time: latestTime, open: 10.8, high: 12.7, low: 10.7, close: 12.6, volume: 350_000 },
  ];
}

function makePatternOnlyBars(anchor = now): Bar[] {
  const latestTime = Math.floor(anchor.getTime() / 1000);
  return [
    { time: latestTime - 6 * 300, open: 10.6, high: 10.7, low: 10.35, close: 10.45, volume: 100_000 },
    { time: latestTime - 5 * 300, open: 10.45, high: 10.5, low: 10.15, close: 10.25, volume: 100_000 },
    { time: latestTime - 4 * 300, open: 10.25, high: 10.3, low: 9.95, close: 10.05, volume: 100_000 },
    { time: latestTime - 3 * 300, open: 10.05, high: 10.1, low: 9.75, close: 9.85, volume: 100_000 },
    { time: latestTime - 2 * 300, open: 9.85, high: 9.9, low: 9.55, close: 9.65, volume: 100_000 },
    { time: latestTime - 300, open: 9.6, high: 9.72, low: 9, close: 9.68, volume: 100_000 },
    { time: latestTime, open: 9.7, high: 9.95, low: 9.65, close: 9.9, volume: 120_000 },
  ];
}

function makeBullishContinuationRetestBars(anchor = now): Bar[] {
  const latestTime = Math.floor(anchor.getTime() / 1000);
  const base = Array.from({ length: 54 }, (_, index) => {
    const close = 10.2 + index * 0.03;
    return {
      time: latestTime - (60 - index) * 300,
      open: close - 0.03,
      high: close + 0.05,
      low: close - 0.08,
      close,
      volume: 100_000,
    };
  });

  return [
    ...base,
    { time: latestTime - 6 * 300, open: 11.82, high: 12.32, low: 11.78, close: 12.25, volume: 130_000 },
    { time: latestTime - 5 * 300, open: 12.18, high: 12.25, low: 12.05, close: 12.14, volume: 110_000 },
    { time: latestTime - 4 * 300, open: 12.1, high: 12.2, low: 11.98, close: 12.08, volume: 105_000 },
    { time: latestTime - 3 * 300, open: 12.06, high: 12.18, low: 12, close: 12.1, volume: 105_000 },
    { time: latestTime - 2 * 300, open: 12.1, high: 12.34, low: 12.06, close: 12.28, volume: 140_000 },
    { time: latestTime, open: 12.3, high: 12.68, low: 12.25, close: 12.6, volume: 350_000 },
  ];
}

function makeBearishContinuationWarningBars(anchor = now): Bar[] {
  const latestTime = Math.floor(anchor.getTime() / 1000);
  return [
    { time: latestTime - 7 * 300, open: 10.6, high: 10.7, low: 10.35, close: 10.45, volume: 100_000 },
    { time: latestTime - 6 * 300, open: 10.45, high: 10.5, low: 10.15, close: 10.25, volume: 100_000 },
    { time: latestTime - 5 * 300, open: 10.25, high: 10.3, low: 9.95, close: 10.05, volume: 100_000 },
    { time: latestTime - 4 * 300, open: 10.05, high: 10.1, low: 9.75, close: 9.85, volume: 100_000 },
    { time: latestTime - 3 * 300, open: 9.85, high: 9.9, low: 9.55, close: 9.65, volume: 100_000 },
    { time: latestTime - 2 * 300, open: 9.7, high: 9.8, low: 8.8, close: 9, volume: 110_000 },
    { time: latestTime - 300, open: 8.95, high: 9.35, low: 8.9, close: 9.3, volume: 105_000 },
    { time: latestTime, open: 9.25, high: 9.3, low: 8.7, close: 8.82, volume: 150_000 },
  ];
}

describe("rules-based trading analysis", () => {
  it("derives default entry planner targets from the active profile reward/risk", () => {
    const profile = makeTradingProfile({
      quality: {
        ...DEFAULT_TRADING_PROFILE.quality,
        minRewardRisk: 2.5,
        minStopBps: 400,
      },
    });
    const planner = deriveDefaultEntryPlanner(makeMomentumBars(), quote, profile);

    expect(planner?.riskRewardRatio).toBe(2.5);
    // quote.price = 12.6; minStopBps 400 → 12.6 * 400/10000 = 0.504 ≈ 0.5
    expect((planner?.entryPrice ?? 0) - (planner?.stopLossPrice ?? 0)).toBeCloseTo(0.504, 2);
    expect(planner?.targetPrice).toBeCloseTo((planner?.entryPrice ?? 0) + ((planner?.entryPrice ?? 0) - (planner?.stopLossPrice ?? 0)) * 2.5);
  });
  it("passes Momentum Scanner A when RVOL, VWAP, EMA stack, daily change, and volume rules align", () => {
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, quote);

    expect(features).not.toBeNull();
    const hit = runMomentumScanner(features!, quote);

    expect(hit.passed).toBe(true);
    expect(hit.reasons).toContain("RVOL is at least 1.5");
    expect(hit.evidence.rvol).toBeGreaterThanOrEqual(1.5);
  });

  it("passes Momentum Scanner A when the stock gapped down overnight but reclaimed intraday", () => {
    // prev close 13.5, open 11.5 → gap ≈ -14.8%
    // price 12.6 vs open 11.5 → session change ≈ +9.6% (clears the +1% threshold)
    // daily rollup vs prev close ≈ -6.7% (would fail the old vs-prev-close gate)
    const gapDownQuote: Quote = { ...quote, previousClose: 13.5, open: 11.5, price: 12.6, change: -0.9, changePercent: -6.67 };
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, gapDownQuote);

    expect(features).not.toBeNull();
    expect(features!.gapPercent).not.toBeNull();
    expect(features!.gapPercent!).toBeLessThan(0);
    expect(features!.sessionChangePercent).toBeGreaterThan(DEFAULT_TRADING_PROFILE.scanners.momentum.minDailyChangePct);

    const hit = runMomentumScanner(features!, gapDownQuote);

    expect(hit.passed).toBe(true);
    expect(hit.reasons).toContain("Session change is above +1%");
    expect(hit.evidence.gapPercent).toBeLessThan(0);
    expect(hit.evidence.sessionChangePercent).toBeGreaterThan(1);
    expect(hit.evidence.previousClose).toBe(13.5);
    expect(hit.evidence.open).toBe(11.5);
  });

  it("fails Momentum Scanner A when session change is below the threshold even after a flat open", () => {
    // open 12.6, price 12.55 → session change ≈ -0.4% (below +1%)
    // previousClose 12.6 → gap ≈ 0%, daily rollup ≈ -0.4%
    const flatOpenQuote: Quote = { ...quote, previousClose: 12.6, open: 12.6, price: 12.55, change: -0.05, changePercent: -0.4 };
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, flatOpenQuote);

    const hit = runMomentumScanner(features!, flatOpenQuote);

    expect(hit.passed).toBe(false);
    expect(hit.reasons).toContain("Session change -0.4% is not above +1%");
  });

  it("reports unavailable session change when today's open is missing", () => {
    const noOpenQuote: Quote = { ...quote, previousClose: 12, open: 0, price: 12.6, change: 0.6, changePercent: 5 };
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, noOpenQuote);

    expect(features!.sessionChangePercent).toBeNull();

    const hit = runMomentumScanner(features!, noOpenQuote);

    expect(hit.passed).toBe(false);
    expect(hit.reasons).toContain("Session change is unavailable (today's open is missing)");
  });

  it("uses trading profile liquidity thresholds in Momentum Scanner A", () => {
    const bars = makeMomentumBars();
    const features = calculateTechnicalFeatures(bars, quote);
    const profile = makeTradingProfile({
      scanners: {
        ...DEFAULT_TRADING_PROFILE.scanners,
        momentum: {
          ...DEFAULT_TRADING_PROFILE.scanners.momentum,
          minQuoteVolumeShares: 3_000_000,
        },
      },
    });

    const hit = runMomentumScanner(features!, quote, profile);

    expect(hit.passed).toBe(false);
    expect(hit.reasons).toContain("Quote volume is below liquidity recheck");
    expect(hit.evidence.minQuoteVolumeShares).toBe(3_000_000);
  });

  it("reports low RVOL separately from unavailable RVOL", () => {
    const bars = makeMomentumBars().map((bar, index) => ({
      ...bar,
      volume: index === 59 ? 100_000 : 300_000,
    }));
    const features = calculateTechnicalFeatures(bars, quote);

    const hit = runMomentumScanner(features!, quote);

    expect(hit.passed).toBe(false);
    expect(hit.reasons).toContain("RVOL 0.33 is below 1.5");
    expect(hit.reasons).not.toContain("RVOL is below 1.5 or unavailable");
  });

  it("reports non-increasing volume with the compared bar volumes", () => {
    const bars = makeMomentumBars().map((bar, index) => ({
      ...bar,
      volume: index === 58 ? 300_000 : index === 59 ? 100_000 : bar.volume,
    }));
    const features = calculateTechnicalFeatures(bars, quote);

    const hit = runMomentumScanner(features!, quote);

    expect(hit.passed).toBe(false);
    expect(hit.reasons).toContain("Latest volume 100K is not above previous volume 300K");
    expect(hit.reasons).not.toContain("Latest volume is not increasing");
  });

  it("uses trading profile mandate thresholds in generated analysis", () => {
    const profile = makeTradingProfile({
      mandate: {
        ...DEFAULT_TRADING_PROFILE.mandate,
        minAdv20Shares: 500_000,
      },
    });

    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      now,
      tradingProfile: profile,
    });

    expect(result.decisionEvidence.mandate?.passed).toBe(false);
    expect(result.decisionEvidence.mandate?.evidence.minAdvShares).toBe(500_000);
    expect(result.analysis.technicalSetup).toContainEqual(expect.stringMatching(/ADV20 is below 500K/));
  });

  it("evaluates mandateInterval when decision interval differs from mandate interval", () => {
    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      mandateInterval: "1d",
      now,
    });

    expect(result.decisionEvidence.mandate?.passed).toBe(false);
    expect(result.decisionEvidence.mandate?.reasons).toContain("Daily interval is not allowed for intraday mandate decisions");
    expect(result.decisionEvidence.mandate?.evidence.interval).toBe("1d");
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

  it("adds candle pattern evidence to setup explanations and scoring without changing setup state", () => {
    const bars = makeBullishPatternReclaimBars();
    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote: { ...quote, price: 12.6, open: 11, high: 12.7, low: 10.7, volume: 2_000_000 },
      bars,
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

    const patternLabels = result.decisionEvidence.candlePatterns?.signals.map((signal) => signal.label) ?? [];
    const vwapReclaim = result.decisionEvidence.setupSignals.find((signal) => signal.setup === "vwap_reclaim");
    const triggerQuality = result.decisionEvidence.quality?.scoreCard?.factors.find((factor) => factor.name === "Trigger quality");

    expect(patternLabels).toContain("Bullish Engulfing");
    expect(vwapReclaim?.state).toBe("triggered");
    expect(vwapReclaim?.reasons).toContain("Bullish Engulfing adds bullish reversal confirmation but does not trigger the setup by itself");
    expect(vwapReclaim?.evidence).toMatchObject({ candlePattern: "Bullish Engulfing", candlePatternStrength: "confirmed" });
    expect(triggerQuality?.reasons[0]).toContain("Bullish Engulfing reversal candle confirmation");
    expect(result.analysis.technicalSetup).toContainEqual(expect.stringMatching(/^CANDLE PATTERNS: .*Bullish Engulfing confirmed bullish reversal/));
  });

  it("adds bullish continuation evidence to setup explanations and scoring without creating setup state", () => {
    const bars = makeBullishContinuationRetestBars();
    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote: { ...quote, price: 12.6, open: 12.3, high: 12.68, low: 12.25, volume: 2_000_000 },
      dailyBars: makeDailyBars(),
      bars,
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.26,
        stopLossPrice: 12.35,
        riskRewardRatio: 2,
      },
      now,
    });

    const patternLabels = result.decisionEvidence.candlePatterns?.signals.map((signal) => signal.label) ?? [];
    const breakoutRetest = result.decisionEvidence.setupSignals.find((signal) => signal.setup === "breakout_retest");
    const triggerQuality = result.decisionEvidence.quality?.scoreCard?.factors.find((factor) => factor.name === "Trigger quality");

    expect(patternLabels).toContain("Rising Three Methods");
    expect(result.decisionEvidence.candlePatterns).toMatchObject({ latestBullishContinuationPattern: "Rising Three Methods", bullishContinuationCount: expect.any(Number) });
    expect(breakoutRetest?.state).toBe("watching");
    expect(breakoutRetest?.reasons).toContain("Rising Three Methods adds bullish continuation confirmation but does not trigger the setup by itself");
    expect(breakoutRetest?.evidence).toMatchObject({ candlePattern: "Rising Three Methods", candlePatternFamily: "continuation" });
    expect(triggerQuality?.reasons[0]).toContain("Rising Three Methods continuation candle confirmation");
    expect(result.analysis.technicalSetup).toContainEqual(expect.stringMatching(/^CANDLE PATTERNS: .*Rising Three Methods strong bullish continuation/));
  });

  it("surfaces bearish continuation patterns as avoid-long warnings without creating triggered setups", () => {
    const bars = makeBearishContinuationWarningBars();
    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote: { ...quote, price: 8.82, open: 9.25, high: 9.3, low: 8.7, volume: 2_000_000 },
      dailyBars: makeDailyBars(),
      bars,
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 8.82,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 9.24,
        stopLossPrice: 8.61,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(result.decisionEvidence.candlePatterns?.signals.map((signal) => signal.label)).toContain("Thrusting Line");
    expect(result.decisionEvidence.candlePatterns).toMatchObject({ latestBearishContinuationPattern: "Thrusting Line", bearishContinuationWarningCount: expect.any(Number) });
    expect(result.decisionEvidence.setupSignals.every((signal) => signal.state !== "triggered")).toBe(true);
    expect(result.decisionEvidence.quality?.passed).toBe(false);
    expect(result.decisionEvidence.quality?.rejectedReasons).toContain(QUALITY_REJECTION_REASONS.noTriggeredSetup);
    expect(result.analysis.warnings).toContain("Thrusting Line is a bearish continuation warning; avoid treating long setups as approved without independent gates.");
  });

  it("does not let candle patterns bypass hard gates or create triggered setups", () => {
    const bars = makePatternOnlyBars();
    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol: "SHOP.TO",
      quote: { ...quote, price: 9.9, open: 10.6, high: 10.7, low: 9, volume: 2_000_000 },
      bars,
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 9.9,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 10.5,
        stopLossPrice: 9.6,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(result.decisionEvidence.candlePatterns?.signals.map((signal) => signal.label)).toContain("Hammer");
    expect(result.decisionEvidence.setupSignals.every((signal) => signal.state !== "triggered")).toBe(true);
    expect(result.decisionEvidence.quality?.passed).toBe(false);
    expect(result.decisionEvidence.quality?.rejectedReasons).toContain(QUALITY_REJECTION_REASONS.noTriggeredSetup);
    expect(result.decisionEvidence.quality?.scoreCard).toBeNull();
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

  it("scores reward structure from nearest local resistance, not distant 52-week headroom", () => {
    const latestTime = Math.floor(now.getTime() / 1000);
    const ivnBars: Bar[] = Array.from({ length: 60 }, (_, index) => {
      const close = index < 6 ? 11.5 : index < 59 ? 11.76 : 11.78;
      return {
        time: latestTime - (59 - index) * 300,
        open: index === 59 ? 11.79 : close - 0.01,
        high: index === 58 ? 11.79 : close + 0.005,
        low: close - 0.02,
        close,
        volume: index < 58 ? 100_000 : index === 58 ? 120_000 : 300_000,
      };
    });

    const analysis = generateRulesBasedStockAnalysis({
      symbol: "IVN.TO",
      quote: {
        ...quote,
        symbol: "IVN.TO",
        price: 11.78,
        previousClose: 11.5,
        fiftyTwoWeekHigh: 13,
      },
      bars: ivnBars,
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 11.78,
        targetProfitPercent: 0.42,
        maxLossPercent: 0.25,
        targetPrice: 11.83,
        stopLossPrice: 11.75,
        riskRewardRatio: 2,
      },
      now,
    });

    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/^FAIL breakout_candidate: .*Next-level headroom is below 2%/));
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/^SCORE Reward structure: 0\/15 .*\(0\.08%\)/));
    expect(analysis.keyLevels.resistance[0]).toBe(11.79);
    expect(analysis.keyLevels.resistance).not.toContain(11.56);
    expect(analysis.keyLevels.resistance).not.toContain(11.67);
  });

  it("labels bullish compression as watch while awaiting breakout confirmation", () => {
    const afterClose = new Date("2026-09-04T21:49:25.702Z");
    const latestTime = Date.parse("2026-09-04T20:00:00.000Z") / 1000;
    const compressionBars: Bar[] = Array.from({ length: 60 }, (_, index) => {
      const close = index < 6 ? 4.1 : index < 59 ? 4.24 : 4.27;
      return {
        time: latestTime - (59 - index) * 30 * 60,
        open: index === 59 ? 4.28 : close - 0.01,
        high: index === 58 ? 4.29 : Math.min(4.29, close + 0.02),
        low: Math.max(4.18, close - 0.03),
        close,
        volume: index === 59 ? 50_000 : 150_000,
      };
    });

    const analysis = generateRulesBasedStockAnalysis({
      symbol: "HIVE.TO",
      quote: {
        ...quote,
        symbol: "HIVE.TO",
        price: 4.27,
        previousClose: 4.05,
        change: 0.22,
        changePercent: 5.43,
        volume: 2_000_000,
        bidPrice: undefined,
        askPrice: undefined,
        fiftyTwoWeekHigh: 4.29,
        marketState: "CLOSED",
        updatedAt: afterClose.toISOString(),
      },
      bars: compressionBars,
      dailyBars: makeDailyBars().map((bar) => ({ ...bar, close: 4.27, volume: 2_000_000 })),
      news: [],
      interval: "30m",
      planner: {
        direction: "long",
        entryPrice: 4.27,
        targetProfitPercent: 10.07,
        maxLossPercent: 4.92,
        targetPrice: 4.7,
        stopLossPrice: 4.06,
        riskRewardRatio: 2,
      },
      now: afterClose,
    });

    expect(analysis.recommendation).toBe("watch");
    expect(analysis.confidence).toBe("low");
    expect(analysis.summary).toContain("WATCH — bullish compression, awaiting breakout confirmation.");
    expect(analysis.summary).toContain("Awaiting breakout confirmation before any entry is considered.");
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/^TRIGGERED range break compression/));
    expect(analysis.technicalSetup).toContainEqual(expect.stringMatching(/^INVALIDATED breakout:/));
    expect(analysis.riskManagement[0]).toContain("Quality gate rejected");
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
    expect(analysis.riskManagement[0]).toContain("Current spread is above the configured maximum");
    expect(analysis.warnings).toContain("Quality gate did not approve this setup for trading.");
  });

  it("allows an unavailable spread only for an opted-in sandbox account", () => {
    const input = {
      symbol: "SHOP.TO",
      quote: { ...quote, bidPrice: undefined, askPrice: undefined },
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m" as const,
      planner: {
        direction: "long" as const,
        entryPrice: 12.6,
        targetProfitPercent: 4.8,
        maxLossPercent: 2.4,
        targetPrice: 13.2,
        stopLossPrice: 12.3,
        riskRewardRatio: 2,
      },
      now,
    };

    const sandbox = generateRulesBasedStockAnalysisWithEvidence({
      ...input,
      hardGateContext: { isSandboxAccount: true },
    });
    const live = generateRulesBasedStockAnalysisWithEvidence({
      ...input,
      hardGateContext: { isSandboxAccount: false },
    });

    expect(sandbox.decisionEvidence.quality?.rejectedReasons).not.toContain(QUALITY_REJECTION_REASONS.spreadUnavailable);
    expect(live.decisionEvidence.quality?.rejectedReasons).toContain(QUALITY_REJECTION_REASONS.spreadUnavailable);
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
    expect(analysis.riskManagement[0]).toContain("Proposed entry chase exceeds the configured ATR limit");
  });

  it("labels planner prices as rejected context when the quality gate fails", () => {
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

    expect(analysis.entryConsiderations).toContain(
      "Rejected planner context (not an entry signal): long entry 13.2, stop 12.9, target 13.8, R:R 2.",
    );
    expect(analysis.entryConsiderations).not.toContainEqual(expect.stringMatching(/^Planner context:/));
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

  it("proves each quality hard failure rejects the decision", () => {
    const planner = {
      direction: "long" as const,
      entryPrice: 12.6,
      targetProfitPercent: 4.8,
      maxLossPercent: 2.4,
      targetPrice: 13.2,
      stopLossPrice: 12.3,
      riskRewardRatio: 2,
    };
    const passingInput = {
      symbol: "SHOP.TO",
      quote,
      bars: makeMomentumBars(),
      dailyBars: makeDailyBars(),
      news: [],
      interval: "5m" as const,
      planner,
      now,
    };
    const cases = [
      {
        reason: QUALITY_REJECTION_REASONS.mandateUniverseEligibilityFailed,
        input: { ...passingInput, quote: { ...quote, currency: "USD", exchange: "NASDAQ", exchangeName: "NasdaqGS" } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.dataStaleMissingOrContradictory,
        input: { ...passingInput, quote: { ...quote, updatedAt: "2026-08-31T13:00:00.000Z" } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.duplicateSignal,
        input: { ...passingInput, hardGateContext: { hasDuplicateSignal: true } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.openPositionExists,
        input: { ...passingInput, hardGateContext: { hasOpenPosition: true } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.activeEntryOrPlanExists,
        input: { ...passingInput, hardGateContext: { hasActivePlanOrEntry: true } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.signalCooldownActive,
        input: { ...passingInput, hardGateContext: { isInCooldown: true } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.noTriggeredSetup,
        input: {
          ...passingInput,
          bars: makeMomentumBars().map((bar) => ({ ...bar, close: 12, high: 12.05, low: 11.95 })),
        },
      },
      {
        reason: QUALITY_REJECTION_REASONS.noScannerPassed,
        input: {
          ...passingInput,
          tradingProfile: makeTradingProfile({
            scanners: {
              momentum: { ...DEFAULT_TRADING_PROFILE.scanners.momentum, minRvol: 100 },
              breakoutCandidate: { ...DEFAULT_TRADING_PROFILE.scanners.breakoutCandidate, minRvol: 100 },
            },
          }),
        },
      },
      {
        reason: QUALITY_REJECTION_REASONS.scoreUnavailable,
        input: {
          ...passingInput,
          bars: makeMomentumBars().map((bar) => ({ ...bar, close: 12, high: 12.05, low: 11.95 })),
        },
      },
      {
        reason: QUALITY_REJECTION_REASONS.scoreBelowThreshold,
        input: {
          ...passingInput,
          tradingProfile: makeTradingProfile({
            quality: { ...DEFAULT_TRADING_PROFILE.quality, minScore: 100 },
          }),
        },
      },
      {
        reason: QUALITY_REJECTION_REASONS.spreadUnavailable,
        input: { ...passingInput, quote: { ...quote, bidPrice: undefined, askPrice: undefined } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.spreadTooWide,
        input: { ...passingInput, quote: { ...quote, bidPrice: 12.5, askPrice: 12.7 } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.entryWindowClosed,
        input: {
          ...passingInput,
          quote: { ...quote, updatedAt: "2026-08-31T19:34:00.000Z" },
          bars: makeMomentumBars(new Date("2026-08-31T19:35:00.000Z")),
          now: new Date("2026-08-31T19:35:00.000Z"),
        },
      },
      {
        reason: QUALITY_REJECTION_REASONS.plannerContextMissing,
        input: { ...passingInput, planner: undefined },
      },
      {
        reason: QUALITY_REJECTION_REASONS.atr14UnavailableForStopDistance,
        input: { ...passingInput, bars: makeMomentumBars().slice(-14) },
      },
      {
        reason: QUALITY_REJECTION_REASONS.plannerRewardRiskInvalid,
        input: { ...passingInput, planner: { ...planner, stopLossPrice: 12.6, targetPrice: 12.6, riskRewardRatio: null } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.rewardRiskBelow2R,
        input: { ...passingInput, planner: { ...planner, targetPrice: 12.75, riskRewardRatio: 0.5 } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.rewardCentsBelowMinimum,
        input: { ...passingInput, planner: { ...planner, targetPrice: 12.61, riskRewardRatio: 0.033 } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.stopCentsBelowMinimum,
        input: { ...passingInput, planner: { ...planner, stopLossPrice: 12.59, targetPrice: 12.7, riskRewardRatio: 2 } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.stopDistanceOutsideAtrRange,
        input: { ...passingInput, planner: { ...planner, stopLossPrice: 12.59, targetPrice: 12.62, riskRewardRatio: 2 } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.entryChaseExceedsAtrLimit,
        input: { ...passingInput, planner: { ...planner, entryPrice: 13.2, targetPrice: 13.8, stopLossPrice: 12.9 } },
      },
      {
        reason: QUALITY_REJECTION_REASONS.resistanceHeadroomBelow2R,
        input: { ...passingInput, quote: { ...quote, fiftyTwoWeekHigh: 12.9 } },
      },
    ];

    for (const testCase of cases) {
      const result = generateRulesBasedStockAnalysisWithEvidence(testCase.input);

      expect(result.decisionEvidence.quality?.passed, testCase.reason).toBe(false);
      expect(result.decisionEvidence.quality?.rejectedReasons, testCase.reason).toContain(testCase.reason);
    }
  });
});
