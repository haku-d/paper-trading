import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const forbidden = vi.hoisted(() => vi.fn(() => { throw new Error("DB/cache access forbidden in replay"); }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: forbidden }) }));
vi.mock("@/lib/market-data/market-data-service", () => ({ marketDataService: new Proxy({}, { get: forbidden }) }));

import { buildV2ChartSignalDayReplay, resolveV2ReplayProfile, runV2ChartSignalReplayFromCli, type V2ChartSignalDayReplayInput } from "../v2-chart-signal-day-replay";
import { DEFAULT_TRADING_PROFILE_V2, DEFAULT_TRADING_PROFILE } from "../trading-profile";
import type { Bar, BarMeta } from "@/lib/market-data/types";
import type { TradeCandidateSignal } from "../trade-candidate-markers";
import * as scoreFeatures from "../v2-chart-features";
import * as barMachine from "../bar-state-machine";
import { calculateChartAtr14 } from "../chart-entry-volatility";
import { computeMomentumScore } from "../momentum-score";
import type { Quote } from "@/lib/market-data/types";
import * as riskEvaluation from "../risk-evaluation";
import * as chartQuality from "../chart-signal-entry";
import * as dailyLiquidity from "../chart-daily-liquidity";
import { RiskEvaluationInputSchema } from "../risk-policy";
import { TradingProfileSnapshotV2Schema } from "../trading-profile";
import { buildV2ReplayBracket } from "../v2-replay-bracket";

const productionScoreBuilder = scoreFeatures.buildV2ScoreInput;

const start = Date.parse("2026-09-14T13:30:00Z") / 1000;
function bars(count = 78): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 10 + i * 0.01;
    return { time: start + i * 300, open: close - 0.02, close, high: close + 0.005, low: close - 0.05, volume: i === 24 ? 2_000_000 : 500_000 };
  });
}
function daily(): Bar[] {
  return Array.from({ length: 60 }, (_, i) => ({ time: start - (61 - i) * 86_400, open: 10, close: 10, high: 10.1, low: 9.9, volume: 1_000_000 }));
}
function barResponse(symbol: string, interval: string): { bars: Bar[]; meta: BarMeta } {
  return { bars: interval === "5m" ? bars() : daily(), meta: { symbol, currency: "CAD", exchange: "TOR", interval, range: "historical-period" } };
}
function signal(prefix: Bar[]): TradeCandidateSignal[] {
  if (prefix.length !== 25) return [];
  return [{ id: "momentum_breakout", direction: "in", time: prefix.at(-1)!.time, barIndex: prefix.length - 1, strength: "strong", confidence: 95, reasons: ["fixture"], evidence: {} }];
}
function input(overrides: Partial<V2ChartSignalDayReplayInput> = {}): V2ChartSignalDayReplayInput {
  return { profile: structuredClone(DEFAULT_TRADING_PROFILE_V2), symbol: "abc.to", date: "2026-09-14", initialBalance: "10000", intradayBars: bars(), benchmarkBars: bars(), dailyBars: daily(), benchmarkDailyBars: daily(), detectSignals: signal, slippageBps: 0, ...overrides };
}
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  expect(forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("v2 chart replay: shared corrected feature contract", () => {
  it("uses percentage-point ATR and reaches entry gates without a test-only adapter", () => {
    const prefix = bars(25);
    const features = productionScoreBuilder(signal(prefix)[0], prefix, { price: prefix.at(-1)!.close } as Quote);
    expect(features.atrPct).toBe(calculateChartAtr14(prefix)! / prefix.at(-1)!.close * 100);
    expect(features.atrPct).toBeGreaterThan(0.35);
    expect(computeMomentumScore(features).ineligible).toBe(false);
    const result = buildV2ChartSignalDayReplay(input());
    expect(result.timeline[24].decision).toBe("ENTRY_PENDING");
    expect(result.timeline[24].evidence?.scoreAtrPctPoints).toBe(features.atrPct);
    expect(result.trades).toHaveLength(1);
    expect(result.assumptions.join(" ")).toContain("percentage points");
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("rejects inconsistent target policy before entry evaluation and supports an explicit 2.25R research variant", () => {
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    profile.quality.minRewardRisk = 2.25;
    expect(() => buildV2ChartSignalDayReplay(input({ profile }))).toThrow(/REPLAY_EXIT_POLICY_INCONSISTENT/);
    const result = buildV2ChartSignalDayReplay(input({ profile, targetR: 2.25 }));
    expect(result.run.targetR).toBe(2.25);
    expect(result.run.exitPolicyId).toBe("RESEARCH_FIXED_2_25R");
    expect(result.timeline[24].decision).toBe("ENTRY_PENDING");
    expect(result.timeline[24].evidence?.rewardRisk).toBeGreaterThanOrEqual(2.25);
    expect(result.timeline[24].reasons).not.toContain("REWARD_RISK_BELOW_MINIMUM");
    expect(() => buildV2ChartSignalDayReplay(input({ targetR: 3 as never }))).toThrow(/targetR/);
  });

  it("does not reject a minimum-compliant research stop because of nearest rounding", () => {
    const entry = 10.000000007;
    const data = bars().map(b => ({ ...b, open: entry, close: entry, high: entry + 0.01, low: entry - 0.01 }));
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    profile.quality.minStopBps = 50;
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile }));
    const row = result.timeline[24];
    expect(row.reasons).not.toContain("STOP_DISTANCE_BELOW_MINIMUM");
    expect(row.evidence?.stopBps).toBeGreaterThanOrEqual(50);
    expect(row.evidence?.roundingDelta).toBeGreaterThanOrEqual(0);
    expect(row.evidence?.["planPrices.stopAtrMultiple"]).toBeLessThan(3);
  });

  it("retains absent ATR and never fabricates a warmup bracket", () => {
    const result = buildV2ChartSignalDayReplay(input({ detectSignals: prefix => prefix.length === 5 ? [{ ...signal(bars(25))[0], time: prefix.at(-1)!.time, barIndex: 4 }] : [] }));
    expect(result.timeline[4].reasons).toContain("PLAN_INPUT_UNAVAILABLE");
    expect(result.timeline[4].evidence?.atrPrice).toBeNull();
    expect(result.timeline[4].evidence?.scoreAtrPctPoints).toBeNull();
    expect(result.timeline[4].evidence?.bracketAvailable).toBe(false);
    expect(result.timeline[4].decision).toBe("REJECTED");
  });

  it("keeps detection, regime and gap diagnostics invariant to future candles", () => {
    const original = buildV2ChartSignalDayReplay(input());
    const changed = input();
    changed.intradayBars = changed.intradayBars.map((b, i) => i > 24 ? { ...b, open: 20, high: 21, low: 19, close: 20 } : b);
    changed.benchmarkBars = changed.benchmarkBars.map((b, i) => i > 24 ? { ...b, open: 2, high: 3, low: 1, close: 2 } : b);
    changed.dailyBars.push({ time: start, open: 999, high: 1000, low: 998, close: 999, volume: 1 });
    changed.benchmarkDailyBars.push({ time: start, open: 999, high: 1000, low: 998, close: 999, volume: 1 });
    expect(buildV2ChartSignalDayReplay(changed).timeline.slice(0, 25)).toEqual(original.timeline.slice(0, 25));
    expect(buildV2ChartSignalDayReplay(input({ intradayBars: bars(25), benchmarkBars: bars(25) })).timeline).toEqual(original.timeline.slice(0, 25));
    expect(original.timeline[24].gapBand).toBe("NORMAL");
    expect(original.timeline[24].gapPct).toBeCloseTo(-0.2);
    expect(forbidden).not.toHaveBeenCalled();
  });
});

describe("v2 replay mechanics with real shared features (not production execution parity)", () => {
  it.each([
    { label: "CAD 15 cap", cap: 15, pct: 0.25, budget: "15", qty: "333" },
    { label: "nondefault CAD cap", cap: 7, pct: 0.25, budget: "7", qty: "155" },
    { label: "percentage binding", cap: 15, pct: 0.005, budget: "5", qty: "111" },
    { label: "just below whole-share border", cap: 0.44999999, pct: 0.25, budget: "0.44999999", qty: "9" },
    { label: "exact whole-share border", cap: 0.45, pct: 0.25, budget: "0.45", qty: "10" },
  ])("uses actual v2 risk/quality/liquidity snapshots and canonical quantity: $label", ({ cap, pct, budget, qty }) => {
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    // Derive the border from the rounded research stop, not an idealized ATR.
    if (cap < 1) {
      const bracket = buildV2ReplayBracket({ entryPrice: bars(25).at(-1)!.close, atrPrice: calculateChartAtr14(bars(25)), minStopBps: profile.quality.minStopBps, targetR: 2 })!;
      const border = new Decimal(String(bars()[25].open)).toDecimalPlaces(8).minus(String(bracket.stopPrice)).mul(10);
      budget = (qty === "9" ? border.minus("0.00000001") : border).toFixed(8);
      cap = Number(budget);
    }
    profile.risk.absoluteRiskPerTradeCad = cap;
    profile.risk.riskPerTradePct = pct;
    const original = structuredClone(profile);
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    const qualitySpy = vi.spyOn(chartQuality, "evaluateChartSignalQuality");
    const liquiditySpy = vi.spyOn(dailyLiquidity, "evaluateChartDailyLiquidity");
    const result = buildV2ChartSignalDayReplay(input({ profile, initialBalance: "100000" }));
    expect(riskSpy).toHaveBeenCalledTimes(1);
    const snapshot = RiskEvaluationInputSchema.parse(riskSpy.mock.calls[0][0]);
    expect(snapshot.profile).toEqual(TradingProfileSnapshotV2Schema.parse(original));
    expect(snapshot.profile.schemaVersion).toBe("trading-profile.v2");
    expect(snapshot.profile.risk.riskPerTradePct).toBe(pct);
    expect(snapshot.account).toMatchObject({ equity: "100000.0000", cashAvailable: "100000.0000" });
    expect(snapshot.portfolio).toMatchObject({ openPositionCount: 0, openRiskAmount: "0" });
    for (const [call] of qualitySpy.mock.calls) expect(call.profile).toEqual(snapshot.profile);
    for (const [call] of liquiditySpy.mock.calls) expect(call.profile).toEqual(snapshot.profile);
    expect(qualitySpy).toHaveBeenCalledTimes(2);
    expect(liquiditySpy.mock.calls.length).toBeGreaterThan(0);
    const canonical = riskEvaluation.evaluateRiskDecision({ ...snapshot, profile: original });
    expect(canonical.outcome).toBe("APPROVE");
    if (canonical.outcome !== "APPROVE") throw new Error("Expected canonical approval");
    expect(result.trades[0].quantity).toBe(canonical.approvedQty);
    expect(result.trades[0].quantity).toBe(qty);
    const riskPerShare = new Decimal(result.trades[0].entryPrice).minus(result.trades[0].stopPrice);
    expect(riskPerShare.mul(qty).lte(budget)).toBe(true);
    expect(riskPerShare.mul(new Decimal(qty).plus(1)).gt(budget)).toBe(true);
    expect(profile).toEqual(original);
  });

  it.each([
    { outcome: "win", exitReason: "TARGET_REACHED", pnl: "22.2000", cash: "10022.2000", budget: "10.0222", riskPerShare: "0.05005", qty: "200", staleQty: "199" },
    { outcome: "loss", exitReason: "PROTECTIVE_STOP_EXECUTED", pnl: "-14.4300", cash: "9985.5700", budget: "9.98557", riskPerShare: "0.05", qty: "199", staleQty: "200" },
  ])("recomputes percentage-bound second-entry risk from flat cash after a fee-paying $outcome", ({ outcome, exitReason, pnl, cash, budget, riskPerShare, qty, staleQty }) => {
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    Object.assign(profile.risk, { riskPerTradePct: 0.1, commissionMin: 1, commissionPerShare: 0.01 });
    const data = bars(32);
    data[25] = outcome === "win" ? { ...data[25], high: 10.5 } : { ...data[25], low: 10 };
    data[30].volume = 2_000_000;
    const prefix = data.slice(0, 31);
    const bracket = buildV2ReplayBracket({ entryPrice: data[30].close, atrPrice: calculateChartAtr14(prefix), minStopBps: profile.quality.minStopBps, targetR: 2 })!;
    // Put the second fill near a share boundary so stale initial equity produces
    // a different whole-share quantity in both scenarios, with real ATR/gates.
    data[31].open = new Decimal(String(bracket.stopPrice)).plus(riskPerShare).toNumber();
    const detect = (visible: Bar[]) => signal(visible.length === 31 ? visible.slice(6) : visible).map(s => ({ ...s, time: visible.at(-1)!.time, barIndex: visible.length - 1 }));
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    const result = buildV2ChartSignalDayReplay(input({ profile, intradayBars: data, benchmarkBars: bars(32), detectSignals: detect }));
    expect(result.trades).toHaveLength(2);
    expect(riskSpy).toHaveBeenCalledTimes(2);
    const [first, second] = result.trades;
    expect(first.quantity).toBe("222");
    expect(first.exitReason).toBe(exitReason);
    expect(first.entryCommission).toBe("2.2200");
    expect(first.exitCommission).toBe("2.2200");
    expect(first.realizedPnl).toBe(pnl);
    const net = new Decimal(first.exitPrice!).minus(first.entryPrice).mul(first.quantity).minus(first.entryCommission).minus(first.exitCommission!);
    const flatCash = new Decimal("10000").plus(net).toFixed(4);
    expect(flatCash).toBe(cash);
    expect(result.timeline[25].decision).toBe("EXITED");
    expect(result.timeline[30]).toMatchObject({ decision: "ENTRY_PENDING", cash: flatCash, equity: flatCash, unrealizedPnl: "0.0000" });
    expect(second.exitAt).toBeNull();
    const snapshot = RiskEvaluationInputSchema.parse(riskSpy.mock.calls[1][0]);
    expect(snapshot.profile).toEqual(TradingProfileSnapshotV2Schema.parse(profile));
    expect(snapshot.account).toMatchObject({ equity: flatCash, cashAvailable: flatCash });
    expect(snapshot.portfolio).toMatchObject({ openPositionCount: 0, openRiskAmount: "0", grossExposureAmount: "0", dayRealizedPnl: pnl });
    const secondBudget = new Decimal(snapshot.account.equity).mul(String(profile.risk.riskPerTradePct)).div(100);
    expect(secondBudget.equals(budget)).toBe(true);
    expect(secondBudget.lt(String(profile.risk.absoluteRiskPerTradeCad))).toBe(true);
    expect(secondBudget.equals("10")).toBe(false);
    const canonical = riskEvaluation.evaluateRiskDecision(snapshot);
    const stale = riskEvaluation.evaluateRiskDecision({ ...snapshot, account: { ...snapshot.account, equity: "10000.0000", cashAvailable: "10000.0000" } });
    expect(canonical.outcome).toBe("APPROVE");
    expect(stale.outcome).toBe("APPROVE");
    if (canonical.outcome !== "APPROVE" || stale.outcome !== "APPROVE") throw new Error("Expected canonical approvals");
    expect(second.quantity).toBe(canonical.approvedQty);
    expect(second.quantity).toBe(qty);
    expect(stale.approvedQty).toBe(staleQty);
    expect(second.quantity).not.toBe(stale.approvedQty);
    const actualRiskPerShare = new Decimal(second.entryPrice).minus(second.stopPrice);
    expect(actualRiskPerShare.equals(riskPerShare)).toBe(true);
    expect(actualRiskPerShare.mul(qty).lte(secondBudget)).toBe(true);
    expect(actualRiskPerShare.mul(new Decimal(qty).plus(1)).gt(secondBudget)).toBe(true);
  });

  it("passes actual v2 gates, fills next open and reconciles cash without DB/cache access", () => {
    const result = buildV2ChartSignalDayReplay(input());
    expect(result.timeline[24].decision).toBe("ENTRY_PENDING");
    expect(result.timeline[24].regime?.regime).toBe("SUPPORTIVE");
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0];
    expect(trade.entryAt).toBe(new Date((start + 25 * 300) * 1000).toISOString());
    expect(trade.entryPrice).toBe("10.23000000");
    expect(trade.exitReason).toBe("BAR_5_TIME_STOP");
    expect(new Decimal(trade.quantity).mul(new Decimal(trade.entryPrice).minus(trade.stopPrice)).lte(15)).toBe(true);
    expect(new Decimal(result.summary.endingCash).equals(new Decimal("10000").plus(result.summary.realizedPnl))).toBe(true);
    expect(result.summary.endingEquity).toBe(result.summary.endingCash);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("rejects v1, incomplete v2 and unknown root/nested profile keys instead of merging defaults", () => {
    expect(() => buildV2ChartSignalDayReplay(input({ profile: DEFAULT_TRADING_PROFILE as never }))).toThrow();
    expect(() => buildV2ChartSignalDayReplay(input({ profile: { schemaVersion: "trading-profile.v2" } as never }))).toThrow();
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    expect(() => buildV2ChartSignalDayReplay(input({ profile: { ...p, typo: true } as never }))).toThrow(/Unknown profile field/);
    expect(() => buildV2ChartSignalDayReplay(input({ profile: { ...p, quality: { ...p.quality, minScroe: 3 } } as never }))).toThrow(/minScroe/);
  });

  it("is invariant to future symbol, benchmark and same-day/future daily candles", () => {
    const base = input();
    const original = buildV2ChartSignalDayReplay(base);
    const changed = input();
    changed.intradayBars = changed.intradayBars.map((b, i) => i > 25 ? { ...b, open: 20, high: 21, low: 19, close: 20 } : b);
    changed.benchmarkBars = changed.benchmarkBars.map((b, i) => i > 25 ? { ...b, open: 2, high: 3, low: 1, close: 2 } : b);
    const future = { time: start, open: 999, high: 1000, low: 998, close: 999, volume: 1 };
    changed.dailyBars.push(future, { ...future, time: start + 86_400 });
    changed.benchmarkDailyBars.push(future);
    expect(buildV2ChartSignalDayReplay(changed).timeline.slice(0, 26)).toEqual(original.timeline.slice(0, 26));
    const truncated = buildV2ChartSignalDayReplay(input({ intradayBars: bars(25), benchmarkBars: bars(25) }));
    expect(truncated.timeline).toEqual(original.timeline.slice(0, 25));
    expect(truncated.summary.pendingEntry).toBe(true);
  });

  it("runs real detection on each completed prefix, never the full future series", () => {
    const detect = vi.fn((prefix: Bar[]) => {
      expect(prefix.at(-1)!.time).toBe(start + (prefix.length - 1) * 300);
      return [];
    });
    const result = buildV2ChartSignalDayReplay(input({ detectSignals: detect }));
    expect(detect.mock.calls.map(([prefix]) => prefix.length)).toEqual(Array.from({ length: 78 }, (_, i) => i + 1));
    expect(result.trades).toHaveLength(0);
    expect(() => buildV2ChartSignalDayReplay(input({ detectSignals: undefined }))).not.toThrow();
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("rejects a hostile benchmark with the production v2 gate", () => {
    const benchmark = bars().map((b, i) => ({ ...b, open: 10 - i * 0.02, close: 9.99 - i * 0.02, high: 10.01 - i * 0.02, low: 9.98 - i * 0.02 }));
    const result = buildV2ChartSignalDayReplay(input({ benchmarkBars: benchmark }));
    expect(result.timeline[24].reasons).toContain("REGIME_HOSTILE_NO_ENTRY");
    expect(result.trades).toHaveLength(0);
  });

  it("rejects insufficient v2 score and an excluded opening gap", () => {
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.quality.minScoreSupportive = 99;
    p.quality.minScoreNeutral = 100;
    expect(buildV2ChartSignalDayReplay(input({ profile: p })).timeline[24].reasons).toContain("REGIME_GATE_FAILED");
    const history = daily().map(b => ({ ...b, open: 8, high: 8.1, low: 7.9, close: 8 }));
    expect(buildV2ChartSignalDayReplay(input({ dailyBars: history })).timeline[24].reasons).toContain("GAP_EXCLUDED");
  });

  it("records an evaluated regime failure when the elevated-gap branch rejects", () => {
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    const prefix = bars(25);
    const score = computeMomentumScore(productionScoreBuilder(signal(prefix)[0], prefix, { price: prefix.at(-1)!.close } as Quote)).total;
    // Clear the base threshold exactly, so only the additional gap premium rejects.
    profile.quality.minScoreSupportive = score;
    profile.quality.minScoreNeutral = score + 1;
    const history = daily().map(b => ({ ...b, open: 9.4, close: 9.4, high: 9.5, low: 9.3 }));
    const row = buildV2ChartSignalDayReplay(input({ profile, dailyBars: history })).timeline[24];
    expect(row.score).toBe(score);
    expect(row.reasons).toContain("ELEVATED_GAP_GATE_FAILED");
    expect(row.reasons).not.toContain("REGIME_GATE_FAILED");
    expect(row.evidence?.regimeGate).toBe("FAIL");
  });

  it("retains next-open evidence when fill lies outside the bracket", () => {
    const data = bars();
    data[25] = { ...data[25], open: 10.5, high: 10.6, low: 10.4, close: 10.5 };
    const row = buildV2ChartSignalDayReplay(input({ intradayBars: data })).timeline[25];
    expect(row.reasons).toContain("FILL_OUTSIDE_BRACKET");
    expect(row.evidence).toMatchObject({ phase: "NEXT_OPEN", entryPrice: 10.5, riskGate: "NOT_EVALUATED", qualityGate: "NOT_EVALUATED" });
  });

  it("honors production missing-spread policy and historical spread fixtures", () => {
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.dataQuality.allowMissingSpreadInSandbox = false;
    expect(buildV2ChartSignalDayReplay(input({ profile: p })).timeline[24].reasons).toContain("SPREAD_UNAVAILABLE");
    const result = buildV2ChartSignalDayReplay(input({ spreads: [{ time: start + 24 * 300, bid: 10, ask: 10.4 }] }));
    expect(result.timeline[24].reasons).toContain("SPREAD_TOO_WIDE");
  });

  it("uses conservative stop-first fills when both bracket legs touch", () => {
    const data = bars();
    data[25] = { ...data[25], low: 10, high: 10.5 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    expect(result.trades[0].exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    expect(new Decimal(result.trades[0].exitPrice!).equals(result.trades[0].stopPrice)).toBe(true);
    expect(result.trades[0].entryAt).toBe(new Date((start + 25 * 300) * 1000).toISOString());
    expect(result.trades[0].exitAt).toBe(new Date((start + 26 * 300) * 1000).toISOString());
    expect(result.trades[0].exitTiming).toBe("INTRABAR_UNKNOWN");
    expect(result.timeline[25].decision).toBe("EXITED");
    expect(result.trades).toHaveLength(1);
  });

  it("fills a protective stop gap at the worse open rather than the stop", () => {
    const data = bars();
    data[26] = { ...data[26], open: 9.9, close: 9.95, high: 10, low: 9.8 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    expect(result.trades[0].exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    expect(result.trades[0].exitPrice).toBe("9.90000000");
    expect(result.trades[0].exitTiming).toBe("BAR_OPEN");
    expect(result.trades[0].exitAt).toBe(new Date((start + 26 * 300) * 1000).toISOString());
  });

  it("reports effective default costs without adding fees to the input profile", () => {
    const replayInput = input();
    delete replayInput.slippageBps;
    delete replayInput.profile.risk.commissionMin;
    delete replayInput.profile.risk.commissionPerShare;
    const original = structuredClone(replayInput.profile);
    const result = buildV2ChartSignalDayReplay(replayInput);
    expect(result.run.costPolicy).toEqual({
      slippageBps: 5, commissionMinCad: 0, perShareCad: 0,
      marketFillSlippage: "COMBINED_SPREAD_IMPACT_PROXY",
      targetFill: "EXACT_LIMIT", bracketPolicy: "TRIGGER_ANCHORED_FILL_RECHECK",
      realizedPnl: "NET_COSTS_ALREADY_DEDUCTED_ONCE",
    });
    expect(result.summary.commissions).toBe("0.0000");
    expect(result.assumptions.join(" ")).toContain("Single-symbol reset");
    expect(replayInput.profile).toEqual(original);
  });

  it.each([
    { balance: "104", min: 1, perShare: 0.1, qty: "10", fee: "1.0000" },
    { balance: "104", min: 1, perShare: 0.15, qty: "10", fee: "1.5000" },
    { balance: "103", min: 1, perShare: 0.1, qty: "9", fee: "1.0000" },
    { balance: "10.5", min: 1, perShare: 0.1, qty: "0", fee: "0.0000" },
  ])("reconciles explicit commission affordability and net costs once: $balance/$perShare", ({ balance, min, perShare, qty, fee }) => {
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    Object.assign(profile.risk, {
      riskPerTradePct: 10, maxOpenRiskPct: 20, absoluteRiskPerTradeCad: 100,
      maxGrossExposurePct: 100, maxSymbolExposurePct: 100, maxSectorExposurePct: 100,
      commissionMin: min, commissionPerShare: perShare,
    });
    const original = structuredClone(profile);
    const data = bars();
    data[25] = { ...data[25], high: 10.5 };
    const result = buildV2ChartSignalDayReplay(input({ profile, initialBalance: balance, intradayBars: data }));
    expect(result.run.costPolicy).toMatchObject({ slippageBps: 0, commissionMinCad: min, perShareCad: perShare });
    expect(profile).toEqual(original);
    if (qty === "0") {
      expect(result.trades).toHaveLength(0);
      expect(result.timeline[25].reasons).toContain("QUANTITY_ROUNDS_TO_ZERO_AFTER_FEES");
      expect(result.summary.endingCash).toBe(new Decimal(balance).toFixed(4));
      expect(result.summary.commissions).toBe(fee);
      return;
    }
    const trade = result.trades[0];
    expect(trade.quantity).toBe(qty);
    expect(trade.entryCommission).toBe(fee);
    expect(trade.exitCommission).toBe(fee);
    const entryCost = new Decimal(trade.entryPrice).mul(qty).plus(fee);
    expect(entryCost.lte(balance)).toBe(true);
    const nextQty = new Decimal(qty).plus(1);
    expect(new Decimal(trade.entryPrice).mul(nextQty).plus(Decimal.max(min, nextQty.mul(String(perShare)))).gt(balance)).toBe(true);
    expect(trade.exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(trade.exitPrice!).equals(trade.targetPrice)).toBe(true);
    const gross = new Decimal(trade.exitPrice!).minus(trade.entryPrice).mul(qty);
    const totalFees = new Decimal(fee).mul(2);
    expect(result.summary.commissions).toBe(totalFees.toFixed(4));
    expect(trade.realizedPnl).toBe(gross.minus(totalFees).toFixed(4));
    expect(result.summary.realizedPnl).toBe(trade.realizedPnl);
    expect(result.summary.endingCash).toBe(new Decimal(balance).plus(gross).minus(totalFees).toFixed(4));
    expect(result.summary.endingEquity).toBe(new Decimal(balance).plus(result.summary.realizedPnl).toFixed(4));
  });

  it.each([
    { balance: "103.3000", qty: "9", commission: "1.0000" },
    { balance: "103.30002", qty: "10", commission: "1.0001" },
  ])("checks actual rounded-fee affordability at the cash boundary: $balance", ({ balance, qty, commission }) => {
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    Object.assign(profile.risk, {
      riskPerTradePct: 10, maxOpenRiskPct: 20, absoluteRiskPerTradeCad: 100,
      maxGrossExposurePct: 100, maxSymbolExposurePct: 100, maxSectorExposurePct: 100,
      commissionMin: 1, commissionPerShare: 0.100006,
    });
    const data = bars(26);
    data[25] = { ...data[25], open: 10.229992 };
    const result = buildV2ChartSignalDayReplay(input({ profile, initialBalance: balance, intradayBars: data, benchmarkBars: bars(26) }));
    const trade = result.trades[0];
    expect(trade.entryPrice).toBe("10.22999200");
    expect(trade.quantity).toBe(qty);
    expect(trade.entryCommission).toBe(commission);
    expect(trade.exitAt).toBeNull();
    const remaining = new Decimal(balance).minus(new Decimal(trade.entryPrice).mul(trade.quantity)).minus(trade.entryCommission);
    expect(remaining.gte(0)).toBe(true);
    expect(result.summary.endingCash).toBe(remaining.toFixed(4));
    expect(result.timeline.every(row => new Decimal(row.cash).gte(0))).toBe(true);
    if (qty === "10") expect(remaining.isZero()).toBe(true);
    else {
      const rejectedCost = new Decimal(trade.entryPrice).mul("10").plus("1.0001");
      expect(rejectedCost.minus(balance).equals("0.00002")).toBe(true);
    }
  });

  it("fills targets at the limit and includes commissions in net accounting", () => {
    const data = bars();
    data[25] = { ...data[25], high: 10.5 };
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.risk.commissionMin = 1;
    p.risk.commissionPerShare = 0.01;
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile: p }));
    const trade = result.trades[0];
    expect(trade.exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(trade.exitPrice!).equals(trade.targetPrice)).toBe(true);
    const expected = new Decimal(trade.exitPrice!).minus(trade.entryPrice).mul(trade.quantity).minus(trade.entryCommission).minus(trade.exitCommission!);
    expect(trade.realizedPnl).toBe(expected.toFixed(4));
    expect(result.summary.commissions).toBe(new Decimal(trade.entryCommission).plus(trade.exitCommission!).toFixed(4));
    expect(result.summary.endingCash).toBe(new Decimal(10000).plus(expected).toFixed(4));
  });

  it("rechecks fill risk and rejects an excessive next-open chase", () => {
    const data = bars();
    data[25] = { ...data[25], open: 10.34, high: 10.4, low: 10.3, close: 10.35 };
    const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    profile.risk.maxEntryGapBps = 50;
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile }));
    expect(result.timeline[25].reasons).toContain("RISK_GAP_LIMIT_EXCEEDED");
    expect(result.timeline[25].evidence).toMatchObject({ phase: "NEXT_OPEN", entryPrice: 10.34, triggerClose: 10.24, riskGate: "FAIL", qualityGate: "NOT_EVALUATED" });
    expect(result.trades).toHaveLength(0);
  });

  it("blocks further entries after a configurable consecutive-loss lock", () => {
    const data = bars();
    data[25] = { ...data[25], low: 10 };
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.risk.consecutiveLossLockCount = 1;
    const detect = (prefix: Bar[]) => signal(prefix.length === 31 ? prefix.slice(6) : prefix).map(s => ({ ...s, time: prefix.at(-1)!.time, barIndex: prefix.length - 1 }));
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile: p, detectSignals: detect }));
    expect(result.timeline[30].reasons).toContain("CONSECUTIVE_LOSS_HALTED");
    expect(result.trades).toHaveLength(1);
  });

  it("uses corporate-action fixtures through the production gate", () => {
    const result = buildV2ChartSignalDayReplay(input({ corpActionEvents: [{ id: "split", symbol: "ABC.TO", type: "STOCK_SPLIT_OR_CONSOLIDATION", eventDate: new Date("2026-09-11T13:30:00Z"), resolutionDate: null }] }));
    expect(result.timeline[24].reasons).toContain("CORP_ACTION_EXCLUDED");
    expect(result.trades).toHaveLength(0);
  });

  it("halts entries on the v2 daily-loss limit independently of consecutive losses", () => {
    const data = bars();
    data[25] = { ...data[25], low: 10 };
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.risk.maxDailyLossPct = 0.01;
    p.risk.consecutiveLossLockCount = 0;
    const detect = (prefix: Bar[]) => signal(prefix.length === 31 ? prefix.slice(6) : prefix).map(s => ({ ...s, time: prefix.at(-1)!.time, barIndex: prefix.length - 1 }));
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile: p, detectSignals: detect }));
    expect(result.timeline[30].reasons).toContain("DAILY_LOSS_HALTED");
    expect(result.timeline[30].reasons).not.toContain("CONSECUTIVE_LOSS_HALTED");
  });

  it("applies adverse market-fill slippage and accounts for open positions without synthetic liquidation", () => {
    const result = buildV2ChartSignalDayReplay(input({ slippageBps: 5, intradayBars: bars(26), benchmarkBars: bars(26) }));
    const trade = result.trades[0];
    expect(trade.entryPrice).toBe("10.23511500");
    expect(trade.exitAt).toBeNull();
    expect(result.summary.closedTrades).toBe(0);
    expect(new Decimal(result.summary.endingEquity).equals(new Decimal(result.summary.endingCash).plus(new Decimal(trade.quantity).mul("10.25")))).toBe(true);
    expect(new Decimal(result.summary.endingEquity).minus(10000).toFixed(4)).toBe(result.summary.unrealizedPnl);
  });

  it("forces an existing position out at the profile's session cutoff", () => {
    const data = bars();
    data[70].volume = 2_000_000;
    const detect = (prefix: Bar[]) => prefix.length === 71 ? [{ ...signal(bars(25))[0], time: prefix.at(-1)!.time, barIndex: prefix.length - 1 }] : [];
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, detectSignals: detect }));
    expect(result.trades[0].exitReason).toBe("END_OF_DAY_FORCED_EXIT");
    expect(result.trades[0].exitAt).toBe("2026-09-14T19:30:00.000Z");
    expect(result.trades[0].exitTiming).toBe("BAR_CLOSE");
  });

  it("passes dimensionless MFE/MAE in R to the actual bar machine and exits Bar 2 for no progress", () => {
    const data = bars();
    data[25] = { ...data[25], open: 10.23, high: 10.235, low: 10.22, close: 10.225 };
    data[26] = { ...data[26], open: 10.225, high: 10.235, low: 10.22, close: 10.225 };
    const actionSpy = vi.spyOn(barMachine, "decideBarAction");
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    const trade = result.trades[0];
    const r = Number(trade.entryPrice) - Number(trade.stopPrice);
    expect(actionSpy.mock.calls).toHaveLength(2);
    const first = actionSpy.mock.calls[0][0].tradeState;
    const second = actionSpy.mock.calls[1][0].tradeState;
    expect(first.currentBarIndex).toBe(1);
    expect(second.currentBarIndex).toBe(2);
    expect(second.mfeInR).toBeCloseTo((10.235 - 10.23) / r);
    expect(second.maeInR).toBeCloseTo((10.23 - 10.22) / r);
    expect(second.mfeInR).toBeLessThan(0.25);
    expect(actionSpy.mock.results[0].value.kind).toBe("HOLD");
    expect(trade.exitReason).toBe("BAR_2_NO_PROGRESS");
    expect(trade.exitTiming).toBe("BAR_CLOSE");
    expect(trade.entryAt).toBe(new Date((start + 25 * 300) * 1000).toISOString());
    expect(trade.exitAt).toBe(new Date((start + 27 * 300) * 1000).toISOString());
  });

  it("does not use the fill candle's high/low/volume to size a next-open entry", () => {
    const base = buildV2ChartSignalDayReplay(input());
    const changed = bars();
    changed[25] = { ...changed[25], high: 50, low: 1, close: 20, volume: 1 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: changed }));
    const { entryAt, entryPrice, quantity, stopPrice, targetPrice } = base.trades[0];
    expect(result.trades[0]).toMatchObject({ entryAt, entryPrice, quantity, stopPrice, targetPrice });
    expect(result.timeline[24]).toEqual(base.timeline[24]);
    expect(result.trades[0].exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
  });

  it("reports signed opening gap percentage points and production bands even without a signal", () => {
    for (const [close, band] of [[10, "NORMAL"], [9.6, "ELEVATED"], [8, "EXCLUDED"]] as const) {
      const history = daily().map(b => ({ ...b, open: close, close, high: close + 0.1, low: close - 0.1 }));
      const result = buildV2ChartSignalDayReplay(input({ dailyBars: history, detectSignals: () => [] }));
      for (const row of result.timeline) {
        expect(row.gapBand).toBe(band);
        expect(row.gapPct).toBeCloseTo((9.98 - close) / close * 100);
      }
    }
  });

  it("fails on missing/invalid history or intraday gaps", () => {
    expect(() => buildV2ChartSignalDayReplay(input({ dailyBars: [] }))).toThrow(/daily history/);
    expect(() => buildV2ChartSignalDayReplay(input({ benchmarkBars: [] }))).toThrow(/benchmark/);
    expect(() => buildV2ChartSignalDayReplay(input({ benchmarkDailyBars: daily().slice(0, 20) }))).toThrow(/benchmark daily history/);
    const data = bars(); data.splice(20, 1);
    expect(() => buildV2ChartSignalDayReplay(input({ intradayBars: data }))).toThrow(/non-contiguous/);
  });

  it("resolves DEFAULT, raw files and profile wrappers with strict validation", () => {
    expect(resolveV2ReplayProfile("DEFAULT")).toEqual(DEFAULT_TRADING_PROFILE_V2);
    const cwd = mkdtempSync(join(tmpdir(), "v2-replay-"));
    try {
      writeFileSync(join(cwd, "raw.json"), JSON.stringify(DEFAULT_TRADING_PROFILE_V2));
      writeFileSync(join(cwd, "wrapper.json"), JSON.stringify({ profile: DEFAULT_TRADING_PROFILE_V2 }));
      writeFileSync(join(cwd, "v1.json"), JSON.stringify(DEFAULT_TRADING_PROFILE));
      expect(resolveV2ReplayProfile("raw.json", cwd)).toEqual(DEFAULT_TRADING_PROFILE_V2);
      expect(resolveV2ReplayProfile("wrapper.json", cwd)).toEqual(DEFAULT_TRADING_PROFILE_V2);
      expect(() => resolveV2ReplayProfile("v1.json", cwd)).toThrow();
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  it("requires a .TO TSX symbol for core fixtures and before CLI fetching", async () => {
    const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => barResponse(symbol, interval));
    for (const symbol of ["AAPL", "ABC.V", "ABC.TO,AAPL", ".TO", ""]) {
      expect(() => buildV2ChartSignalDayReplay(input({ symbol }))).toThrow(/TSX symbol ending in \.TO/);
      await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol, date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") })).rejects.toThrow(/TSX symbol ending in \.TO/);
    }
    expect(getBarsForPeriod).not.toHaveBeenCalled();
    expect(buildV2ChartSignalDayReplay(input()).assumptions.join(" ")).toContain("caller-trusted and assumed CAD/Toronto");
  });

  it.each([0, 1, 2, 3])("fails closed on invalid or missing metadata for response %i (all four streams)", async (badIndex) => {
    const cases: { override: Partial<BarMeta> | null; error: RegExp }[] = [
      { override: { currency: "USD" }, error: /expected currency CAD/ },
      { override: { exchange: "NYQ" }, error: /expected Toronto venue/ },
      { override: null, error: /Missing bar metadata/ },
      { override: { symbol: "OTHER.TO" }, error: /symbol mismatch/ },
      { override: { interval: "2m" }, error: /expected interval/ },
    ];
    for (const { override, error } of cases) {
      let index = 0;
      const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => {
        const response = barResponse(symbol, interval);
        if (index++ === badIndex) {
          if (override === null) Reflect.deleteProperty(response, "meta"); // Malformed provider response despite its declared type.
          else response.meta = { ...response.meta, ...override };
        }
        return response;
      });
      await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "abc.to", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") })).rejects.toThrow(error);
      expect(getBarsForPeriod).toHaveBeenCalledTimes(4);
    }
  });

  it.each(["TOR", "TSX", "XTSE"])("accepts CAD metadata with venue %s and exact normalized symbols", async (exchange) => {
    const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => {
      const response = barResponse(symbol, interval);
      response.meta = { ...response.meta, exchange, symbol: ` ${symbol.toLowerCase()} ` };
      return response;
    });
    const result = await runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: " abc.to ", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") });
    expect(result.run.symbol).toBe("ABC.TO");
    expect(result.run.benchmarkSymbol).toBe("XIU.TO");
  });

  it("CLI loads only bounded historical symbol/benchmark 5m and >=3mo daily periods", async () => {
    const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => barResponse(symbol, interval));
    const result = await runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "abc.to", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") });
    expect(result.run.symbol).toBe("ABC.TO");
    expect(getBarsForPeriod).toHaveBeenCalledTimes(4);
    for (const call of getBarsForPeriod.mock.calls as unknown as [string, string, number, number][]) {
      expect(call[3]).toBeLessThanOrEqual(start + 6.5 * 3600);
      expect(call[2]).toBeLessThan(call[3]);
      if (call[1] === "1d") expect(call[3] - call[2]).toBeGreaterThanOrEqual(90 * 86_400);
    }
    expect(forbidden).not.toHaveBeenCalled();
    await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "ABC.TO", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod: async (symbol, interval) => ({ ...barResponse(symbol, interval), bars: [] }), now: new Date("2026-09-15T00:00:00Z") })).rejects.toThrow(/Missing/);
    await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "ABC.TO", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-14T15:00:00Z") })).rejects.toThrow(/completed historical session/);
  });
});
