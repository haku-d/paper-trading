import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
// The pure decision does not use this DB-backed service; isolate its market-data import.
vi.mock("@/lib/trading-engine/daily-loss-monitor", () => ({
  monitorAccountDailyLoss: vi.fn(),
}));
vi.mock("@/lib/trading-engine/journal", () => ({
  calculateTradeJournalMetrics: vi.fn(),
}));

import { computeMomentumScore, type MomentumScoreInput } from "@/lib/trading-engine/momentum-score";
import type { MarketRegimeDecision } from "@/lib/trading-engine/market-regime";
import {
  DEFAULT_TRADING_PROFILE_V2,
  type TradingProfileSnapshotV2,
} from "@/lib/trading-engine/trading-profile";
import { decideV2Entry, type V2RunnerInput } from "@/lib/trading-engine/v2-runner";

const AS_OF = new Date("2026-09-21T15:25:00.000Z");

function scoreFeatures(total: 63 | 64 | 65 | 76 | 79 | 80 | 100): MomentumScoreInput {
  // Baseline: volatility 20 + RVOL 0 + trend 15 + structure 20 + trigger 15 + execution 10 = 80.
  const base: MomentumScoreInput = {
    atrPct: 1,
    rvol: 1,
    trend: {
      priceAboveVwap: true,
      priceAboveEma20: true,
      ema20AboveEma50: true,
      vwapReclaimTrigger: false,
    },
    structure: {
      clearReferenceLevel: true,
      levelRespectedByPriorBars: true,
      structuralStopFitsAtrLimits: true,
      sufficientHeadroom: true,
    },
    triggerCandle: {
      closeLocationValue: 0.85,
      isBullish: true,
      closesBeyondRequiredLevel: true,
      volumeGreaterThanPrior: true,
    },
    execution: { spreadBps: 8, orderNotionalPctOfFiveMinBarVolume: 0.4 },
  };
  switch (total) {
    case 63:
      return {
        ...base,
        rvol: 1.2,
        trend: { ...base.trend, ema20AboveEma50: false },
        structure: {
          clearReferenceLevel: false,
          levelRespectedByPriorBars: false,
          structuralStopFitsAtrLimits: false,
          sufficientHeadroom: false,
        },
      };
    case 64:
      return {
        ...base,
        atrPct: 0.5,
        structure: { ...base.structure, structuralStopFitsAtrLimits: false, sufficientHeadroom: false },
      };
    case 65:
      return {
        ...base,
        structure: {
          clearReferenceLevel: true,
          levelRespectedByPriorBars: false,
          structuralStopFitsAtrLimits: false,
          sufficientHeadroom: false,
        },
      };
    case 76:
      return { ...base, execution: { ...base.execution, spreadBps: 18 } };
    case 79:
      return {
        ...base,
        rvol: 1.5,
        trend: { ...base.trend, ema20AboveEma50: false },
        structure: { ...base.structure, sufficientHeadroom: false },
        triggerCandle: { ...base.triggerCandle, volumeGreaterThanPrior: false },
      };
    case 80:
      return base;
    case 100:
      return { ...base, rvol: 3 };
  }
}

function regimeDecision(regime: MarketRegimeDecision["regime"]): MarketRegimeDecision {
  return {
    regime,
    score: regime === "SUPPORTIVE" ? 0.85 : regime === "NEUTRAL" ? 0.5 : 0.15,
    reasonCodes: [],
    reasons: [`Pre-classified ${regime} regime`],
    inputs: {
      vwap: 100,
      emaShort: 100,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 100,
      sessionChangePct: 0,
      barCount: 60,
    },
  };
}

function profileWithMinimums(minScoreSupportive: number, minScoreNeutral: number): TradingProfileSnapshotV2 {
  return {
    ...DEFAULT_TRADING_PROFILE_V2,
    quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minScoreSupportive, minScoreNeutral },
  };
}

function entryInput(overrides: Partial<V2RunnerInput> = {}): V2RunnerInput {
  return {
    accountId: "acct-gap-gates",
    symbol: "BTE.TO",
    asOf: AS_OF,
    profile: DEFAULT_TRADING_PROFILE_V2,
    scoreInput: scoreFeatures(80),
    regime: regimeDecision("SUPPORTIVE"),
    todayOpen: 105,
    priorClose: 100,
    corpActionEvents: [],
    killSwitchActive: false,
    recordRejection: false,
    setup: "BREAKOUT_RETEST",
    barTime: AS_OF,
    // decideV2Entry only authorizes planning; it does not consume plan inputs.
    planInput: {} as V2RunnerInput["planInput"],
    ...overrides,
  };
}

function expectRejection(input: V2RunnerInput, reasonCode: string) {
  expect(decideV2Entry(input)).toMatchObject({ outcome: "REJECTED", reasonCode });
}

function expectPlanned(input: V2RunnerInput, total: number, band: "NORMAL" | "ELEVATED") {
  expect(decideV2Entry(input)).toMatchObject({
    outcome: "TRADE_PLANNED",
    score: { total, ineligible: false },
    gap: { band },
  });
}

describe("decideV2Entry: base regime then elevated-gap premium", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([63, 64, 65, 76, 79, 80, 100] as const)("real feature factory produces eligible score %i", (total) => {
    expect(computeMomentumScore(scoreFeatures(total))).toMatchObject({ total, ineligible: false });
  });

  it("uses default base minimums SUPPORTIVE 75 and NEUTRAL 80", () => {
    expect(DEFAULT_TRADING_PROFILE_V2.quality).toMatchObject({ minScoreSupportive: 75, minScoreNeutral: 80 });
  });

  it("allows NORMAL SUPPORTIVE score 76 above base minimum 75", () => {
    expectPlanned(entryInput({ todayOpen: 102, scoreInput: scoreFeatures(76) }), 76, "NORMAL");
  });

  it.each([76, 79] as const)("rejects ELEVATED SUPPORTIVE score %i below premium 80 after passing base 75", (total) => {
    expectRejection(entryInput({ scoreInput: scoreFeatures(total) }), "ELEVATED_GAP_GATE_FAILED");
  });

  it("allows ELEVATED SUPPORTIVE score 80 at exact premium boundary", () => {
    expectPlanned(entryInput(), 80, "ELEVATED");
  });

  it("allows ELEVATED NEUTRAL score 80 at default base and premium boundaries (not 80 + 5)", () => {
    expectPlanned(entryInput({ regime: regimeDecision("NEUTRAL") }), 80, "ELEVATED");
  });

  it("rejects default NEUTRAL score 79 at the base gate before considering premium 80", () => {
    expectRejection(entryInput({ regime: regimeDecision("NEUTRAL"), scoreInput: scoreFeatures(79) }), "REGIME_GATE_FAILED");
  });

  it.each([76, 79] as const)("custom NEUTRAL minimum 75 does not bypass premium 80 at score %i", (total) => {
    const input = entryInput({
      profile: profileWithMinimums(75, 75),
      regime: regimeDecision("NEUTRAL"),
      scoreInput: scoreFeatures(total),
    });
    expectPlanned({ ...input, todayOpen: 102 }, total, "NORMAL");
    expectRejection(input, "ELEVATED_GAP_GATE_FAILED");
  });

  it("allows custom NEUTRAL minimum 75 at exact premium 80", () => {
    expectPlanned(entryInput({ profile: profileWithMinimums(75, 75), regime: regimeDecision("NEUTRAL") }), 80, "ELEVATED");
  });

  it("rejects score 80 at custom NEUTRAL base minimum 85 even though premium 80 passes", () => {
    expectRejection(entryInput({ profile: profileWithMinimums(75, 85), regime: regimeDecision("NEUTRAL") }), "REGIME_GATE_FAILED");
  });

  it.each(["SUPPORTIVE", "NEUTRAL"] as const)("reports low score 63 as REGIME_GATE_FAILED in ELEVATED %s", (regime) => {
    expectRejection(entryInput({ regime: regimeDecision(regime), scoreInput: scoreFeatures(63) }), "REGIME_GATE_FAILED");
  });

  it.each(["SUPPORTIVE", "NEUTRAL"] as const)("custom supportive minimum 60 yields exact elevated boundary 65 in %s", (regime) => {
    const input = entryInput({ profile: profileWithMinimums(60, 60), regime: regimeDecision(regime) });
    expectPlanned({ ...input, todayOpen: 102, scoreInput: scoreFeatures(64) }, 64, "NORMAL");
    expectRejection({ ...input, scoreInput: scoreFeatures(64) }, "ELEVATED_GAP_GATE_FAILED");
    expectPlanned({ ...input, scoreInput: scoreFeatures(65) }, 65, "ELEVATED");
  });

  it.each([102, 103, 108, 97, 92])("HOSTILE never allows even score 100 at open %i", (todayOpen) => {
    expectRejection(entryInput({ todayOpen, regime: regimeDecision("HOSTILE"), scoreInput: scoreFeatures(100) }), "REGIME_HOSTILE_NO_ENTRY");
  });

  it.each([103, 108, 97, 92])("includes exact absolute gap boundary at open %i in ELEVATED", (todayOpen) => {
    expectRejection(entryInput({ todayOpen, scoreInput: scoreFeatures(76) }), "ELEVATED_GAP_GATE_FAILED");
    expectPlanned(entryInput({ todayOpen }), 80, "ELEVATED");
  });

  it.each([108.01, 91.99])("excludes absolute gaps just over 8%% at open %s even with score 100", (todayOpen) => {
    expectRejection(entryInput({ todayOpen, scoreInput: scoreFeatures(100) }), "GAP_EXCLUDED");
  });

  it.each([102, 105])("ATR below 0.35%% remains ineligible before score gates at open %i", (todayOpen) => {
    const scoreInput = { ...scoreFeatures(100), atrPct: 0.349 };
    expect(computeMomentumScore(scoreInput)).toMatchObject({ total: 80, ineligible: true });
    expectRejection(entryInput({ todayOpen, scoreInput }), "SCORE_INELIGIBLE");
  });
});
