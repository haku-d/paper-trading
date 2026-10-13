import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/trading-engine/trading-profile", async (original) => ({
  ...await original<typeof import("@/lib/trading-engine/trading-profile")>(),
  get STRATEGY_V2_ENABLED() { return flags.enabled; },
}));
vi.mock("@/lib/trading-engine/autonomous-chart-signal-runner", async (original) => ({ ...await original<typeof import("@/lib/trading-engine/autonomous-chart-signal-runner")>(), loadAutonomousChartSignalSequenceState: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {
  account: { findFirst: vi.fn() },
  tradingProfile: { findFirst: vi.fn() },
  tradingProfileVersion: { findFirst: vi.fn() },
} }));
vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getQuote: vi.fn(), getBars: vi.fn() },
}));
vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({ getOrCreateActiveTradingProfile: vi.fn() }));
vi.mock("@/lib/trading-engine/xtse-calendar", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/trading-engine/xtse-calendar")>(),
  getXtseSession: vi.fn(),
}));
vi.mock("@/lib/trading-engine/trade-candidate-markers", () => ({ detectTradeCandidateSignals: vi.fn() }));
vi.mock("@/lib/trading-engine/chart-signal-entry", () => ({
  selectChartEntrySignal: vi.fn(), classifyChartEntrySequence: vi.fn(), evaluateChartSignalQuality: vi.fn(),
}));
vi.mock("@/lib/trading-engine/v2-chart-features", () => ({ buildV2ScoreInput: vi.fn() }));
vi.mock("@/lib/trading-engine/consecutive-loss-monitor", () => ({ monitorAccountConsecutiveLosses: vi.fn() }));
vi.mock("@/lib/trading-engine/market-regime", () => ({ buildMarketRegimeInputFromBars: vi.fn(), classifyMarketRegime: vi.fn() }));
vi.mock("@/lib/trading-engine/v2-runner", () => ({
  decideV2Entry: vi.fn(), V2_RUNNER_REJECTION_REASONS: { CONSECUTIVE_LOSS_HALTED: "CONSECUTIVE_LOSS_HALTED" },
}));
vi.mock("@/lib/trading-engine/rejected-trigger-journal", () => ({ recordRejectedTrigger: vi.fn() }));
vi.mock("@/lib/trading-engine/journal", () => ({ recordEngineJournalEntry: vi.fn() }));
vi.mock("@/lib/trading-engine/autonomous-paper-engine", async (original) => ({
  deriveChartSignalPrices: (await original<typeof import("@/lib/trading-engine/autonomous-paper-engine")>()).deriveChartSignalPrices,
  executeAutonomousPaperEntryFromChartSignal: vi.fn(), executeAutonomousPaperExitFromChartSignal: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { getOrCreateActiveTradingProfile, type TradingProfileRecord } from "@/lib/trading-engine/trading-profile-repository";
import { getXtseSession } from "@/lib/trading-engine/xtse-calendar";
import { detectTradeCandidateSignals, type TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";
import { loadAutonomousChartSignalSequenceState } from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { selectChartEntrySignal, evaluateChartSignalQuality } from "@/lib/trading-engine/chart-signal-entry";
import { buildV2ScoreInput } from "@/lib/trading-engine/v2-chart-features";
import { monitorAccountConsecutiveLosses } from "@/lib/trading-engine/consecutive-loss-monitor";
import { classifyMarketRegime } from "@/lib/trading-engine/market-regime";
import { decideV2Entry } from "@/lib/trading-engine/v2-runner";
import { recordRejectedTrigger } from "@/lib/trading-engine/rejected-trigger-journal";
import { recordEngineJournalEntry } from "@/lib/trading-engine/journal";
import { executeAutonomousPaperEntryFromChartSignal, executeAutonomousPaperExitFromChartSignal } from "@/lib/trading-engine/autonomous-paper-engine";
import { DEFAULT_TRADING_PROFILE_V2, DEFAULT_TRADING_PROFILE, type RuntimeTradingProfileSnapshot } from "@/lib/trading-engine/trading-profile";
import { computeMomentumScore, type MomentumScoreInput } from "@/lib/trading-engine/momentum-score";
import { runV2AutonomousChartSignalForSymbol } from "@/lib/trading-engine/v2-runner-integration";

const asOf = new Date("2026-09-21T15:25:00.000Z");
const options = { userId: "user-1", accountId: "acct-1", symbol: "BTE.TO", asOf };
const profile = { ...DEFAULT_TRADING_PROFILE_V2, profileVersionId: "research.v38" };
function pinnedRecord(snapshot: RuntimeTradingProfileSnapshot = profile): TradingProfileRecord {
  return {
    snapshot,
    profile: { id: snapshot.profileId, userId: options.userId, accountId: options.accountId },
    version: { id: snapshot.profileVersionId, profileId: snapshot.profileId },
  } as TradingProfileRecord;
}
const signal = { id: "momentum_breakout", time: asOf.getTime() / 1000 - 300, evidence: { support: 9.9, targetPrice: 10.2 } };
const regime = { regime: "SUPPORTIVE", score: 5, reasons: [] };
const scoreInput: MomentumScoreInput = {
  atrPct: 0.008, rvol: 2,
  trend: { priceAboveVwap: true, priceAboveEma20: true, ema20AboveEma50: true, vwapReclaimTrigger: false },
  structure: { clearReferenceLevel: true, levelRespectedByPriorBars: true, structuralStopFitsAtrLimits: true, sufficientHeadroom: true },
  triggerCandle: { closeLocationValue: 0.9, isBullish: true, closesBeyondRequiredLevel: true, volumeGreaterThanPrior: true },
  execution: { spreadBps: 10, orderNotionalPctOfFiveMinBarVolume: 0.4 },
};

// These tests verify audit wiring, not sandbox lifecycle eligibility or execution.
describe("v2 runner rejection diagnostics", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    flags.enabled = true;
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([]);
    vi.mocked(loadAutonomousChartSignalSequenceState).mockResolvedValue({});
    vi.mocked(prisma.account.findFirst).mockResolvedValue({ id: options.accountId } as never);
    vi.mocked(prisma.tradingProfile.findFirst).mockResolvedValue({ id: profile.profileId } as never);
    vi.mocked(prisma.tradingProfileVersion.findFirst).mockResolvedValue({ id: profile.profileVersionId } as never);
    vi.mocked(getOrCreateActiveTradingProfile).mockResolvedValue({ snapshot: profile } as never);
    vi.mocked(getXtseSession).mockReturnValue({ isOpen: true } as never);
    const bars = Array.from({ length: 30 }, (_, i) => ({
      time: asOf.getTime() / 1000 - (30 - i) * 300, open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000,
    }));
    vi.mocked(marketDataService.getBars).mockResolvedValue({ bars } as never);
    vi.mocked(marketDataService.getQuote).mockResolvedValue({ symbol: "BTE.TO", price: 10 } as never);
    vi.mocked(selectChartEntrySignal).mockReturnValue({ action: "ENTER", signal } as never);
    vi.mocked(buildV2ScoreInput).mockReturnValue(scoreInput);
    vi.mocked(classifyMarketRegime).mockReturnValue(regime as never);
    vi.mocked(monitorAccountConsecutiveLosses).mockResolvedValue({ outcome: "ACTIVE" } as never);
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "REJECTED", reasonCode: "SCORE_INELIGIBLE", reasons: ["ATR below floor"] });
    vi.mocked(recordRejectedTrigger).mockResolvedValue({ id: "rejection-1", idempotencyKey: "key", created: true });
  });

  it.each([false, true])("filters developing candles and preserves completed exits: %s", async (completedExit) => {
    const original = await marketDataService.getBars("BTE.TO", "5m", "1d");
    const developing = { ...original.bars[29], time: asOf.getTime() / 1000 - 60 };
    vi.mocked(marketDataService.getBars).mockResolvedValue({ bars: [...original.bars, developing] } as never);
    vi.mocked(detectTradeCandidateSignals).mockImplementation((bars) => bars.filter(bar => bar.time === (completedExit ? signal.time : developing.time)).map(bar => ({ id: "candle_pattern_exit", direction: "out", strength: "confirmed", confidence: 90, time: bar.time, barIndex: bars.indexOf(bar), evidence: {}, reasons: [] })));
    vi.mocked(loadAutonomousChartSignalSequenceState).mockResolvedValue({ hasOpenPosition: true });
    vi.mocked(executeAutonomousPaperExitFromChartSignal).mockResolvedValue({ outcome: "EXIT_CREATED", tradeId: "trade-1", exitOrderId: "exit-1", reasonCodes: [] });
    vi.mocked(selectChartEntrySignal).mockReturnValue({ action: "SKIPPED", reason: "OUT_ONLY" });
    const result = await runV2AutonomousChartSignalForSymbol(options);
    expect(result.outcome).toBe(completedExit ? "EXIT_CREATED" : "NO_SIGNAL");
    expect(detectTradeCandidateSignals).toHaveBeenCalledWith(original.bars, expect.anything());
    expect(executeAutonomousPaperExitFromChartSignal).toHaveBeenCalledTimes(completedExit ? 1 : 0);
  });

  it.each(["disabled flag", "v1 profile", "unavailable entry profile", "missing daily history", "short ATR history"])("executes actionable exits before %s can block entries", async (condition) => {
    const out: TradeCandidateSignal = { id: "candle_pattern_exit", direction: "out", strength: "confirmed", confidence: 90, time: signal.time, barIndex: 29, evidence: {}, reasons: ["VWAP lost"] };
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([out]);
    vi.mocked(loadAutonomousChartSignalSequenceState).mockResolvedValue({ hasOpenTrade: true, hasOpenPosition: true });
    vi.mocked(executeAutonomousPaperExitFromChartSignal).mockResolvedValue({ outcome: "EXIT_CREATED", tradeId: "trade-1", exitOrderId: "exit-1", reasonCodes: [] });
    if (condition === "disabled flag") flags.enabled = false;
    const runtimeProfile = condition === "v1 profile" ? pinnedRecord(DEFAULT_TRADING_PROFILE) : undefined;
    if (condition === "unavailable entry profile") vi.mocked(getOrCreateActiveTradingProfile).mockRejectedValue(new Error("profile down"));
    if (condition === "missing daily history") {
      const bars = vi.mocked(marketDataService.getBars).getMockImplementation();
      vi.mocked(marketDataService.getBars).mockImplementation(async (...args) => {
        if (args[1] === "1d") throw new Error("daily provider unavailable");
        return bars!(...args);
      });
    }
    if (condition === "short ATR history") {
      out.barIndex = 0;
      vi.mocked(marketDataService.getBars).mockResolvedValue({ bars: [{ time: signal.time, open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 }] } as never);
    }
    expect(await runV2AutonomousChartSignalForSymbol({ ...options, runtimeProfile })).toMatchObject({ outcome: "EXIT_CREATED", lifecycle: { exitOrderId: "exit-1" } });
    expect(executeAutonomousPaperExitFromChartSignal).toHaveBeenCalledWith({ userId: options.userId, accountId: options.accountId, symbol: options.symbol, signal: out, asOf });
    expect(getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(selectChartEntrySignal).not.toHaveBeenCalled();
    expect(buildV2ScoreInput).not.toHaveBeenCalled();
    expect(monitorAccountConsecutiveLosses).not.toHaveBeenCalled();
    expect(decideV2Entry).not.toHaveBeenCalled();
    expect(evaluateChartSignalQuality).not.toHaveBeenCalled();
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("keeps entries disabled when the v2 flag is off", async () => {
    flags.enabled = false;
    expect(await runV2AutonomousChartSignalForSymbol(options)).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["V2_ENTRIES_DISABLED"] });
    expect(decideV2Entry).not.toHaveBeenCalled();
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("uses supplied exit sequence state without querying it again", async () => {
    const out: TradeCandidateSignal = { id: "candle_pattern_exit", direction: "out", strength: "confirmed", confidence: 90, time: signal.time, barIndex: 29, evidence: {}, reasons: [] };
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([out]);
    vi.mocked(executeAutonomousPaperExitFromChartSignal).mockResolvedValue({ outcome: "EXIT_CREATED", tradeId: "trade-1", exitOrderId: "exit-1", reasonCodes: [] });
    expect((await runV2AutonomousChartSignalForSymbol({ ...options, sequenceState: { hasOpenPosition: true } })).outcome).toBe("EXIT_CREATED");
    expect(loadAutonomousChartSignalSequenceState).not.toHaveBeenCalled();
  });

  it.each(["watch", "stale", "no position"])("does not execute a %s exit marker", async (condition) => {
    const out: TradeCandidateSignal = { id: "candle_pattern_exit", direction: "out", strength: condition === "watch" ? "watch" : "confirmed", confidence: 90, time: condition === "stale" ? signal.time - 300 : signal.time, barIndex: condition === "stale" ? 28 : 29, evidence: {}, reasons: [] };
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([out]);
    vi.mocked(loadAutonomousChartSignalSequenceState).mockResolvedValue(condition === "no position" ? {} : { hasOpenPosition: true });
    vi.mocked(selectChartEntrySignal).mockReturnValue({ action: "SKIPPED", reason: "OUT_ONLY" });
    expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("NO_SIGNAL");
    expect(executeAutonomousPaperExitFromChartSignal).not.toHaveBeenCalled();
  });

  it("preserves an exit lifecycle rejection rather than falling through to entry gates", async () => {
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([{ id: "candle_pattern_exit", direction: "out", strength: "confirmed", confidence: 90, time: signal.time, barIndex: 29, evidence: {}, reasons: [] }]);
    vi.mocked(loadAutonomousChartSignalSequenceState).mockResolvedValue({ hasOpenTrade: true });
    vi.mocked(executeAutonomousPaperExitFromChartSignal).mockResolvedValue({ outcome: "BLOCKED", reasonCodes: ["NO_OPEN_POSITION_FOR_EXIT"] });
    expect(await runV2AutonomousChartSignalForSymbol(options)).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["NO_OPEN_POSITION_FOR_EXIT"] });
    expect(selectChartEntrySignal).not.toHaveBeenCalled();
    expect(decideV2Entry).not.toHaveBeenCalled();
  });

  it("reports committed entry identifiers when the engine needs link reconciliation", async () => {
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(scoreInput), regime } as never);
    vi.mocked(evaluateChartSignalQuality).mockReturnValue({ passed: true, rejectedReasons: [], factors: [], score: 100 });
    const lifecycle = { outcome: "BLOCKED" as const, reasonCodes: ["ENTRY_ORDER_CREATED_LINK_PENDING"], entryOrderId: "committed-entry", planId: "plan-1", reservationId: "risk-1" };
    vi.mocked(executeAutonomousPaperEntryFromChartSignal).mockResolvedValue(lifecycle);
    expect(await runV2AutonomousChartSignalForSymbol(options)).toMatchObject({ outcome: "BLOCKED", lifecycle });
    expect(executeAutonomousPaperEntryFromChartSignal).toHaveBeenCalledOnce();
  });

  it("passes the exact quality bracket and actual regime/gap context to the engine", async () => {
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(scoreInput), regime } as never);
    vi.mocked(evaluateChartSignalQuality).mockReturnValue({ passed: true, rejectedReasons: [], factors: [], score: 100 });
    vi.mocked(executeAutonomousPaperEntryFromChartSignal).mockResolvedValue({ outcome: "ENTRY_CREATED" } as never);
    expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("ENTRY_CREATED");
    const qualityInput = vi.mocked(evaluateChartSignalQuality).mock.calls[0][0];
    const engineInput = vi.mocked(executeAutonomousPaperEntryFromChartSignal).mock.calls[0][0];
    expect(engineInput.prices).toEqual({ entryPrice: qualityInput.entryPrice, stopPrice: qualityInput.stopPrice, targetPrice: qualityInput.targetPrice });
    expect(engineInput.planMetadata).toMatchObject({ regime: { regime: "SUPPORTIVE", score: 5, proxySymbol: "XIU.TO", asOf: asOf.toISOString() }, exitModel: "FIXED_2R" });
    expect(engineInput.tradingProfile).toBe(qualityInput.profile);
  });

  it.each(["repository", "runtime"] as const)("strictly rejects missing v2 settings from the %s snapshot instead of default-merging", async (source) => {
    const { barStateMachine: _barStateMachine, ...observation } = profile.observation;
    const record = pinnedRecord();
    // Deliberately malformed boundary input: the runtime type is not validation.
    record.snapshot = { ...profile, observation } as unknown as RuntimeTradingProfileSnapshot;
    vi.mocked(getOrCreateActiveTradingProfile).mockResolvedValue(record);
    const result = await runV2AutonomousChartSignalForSymbol({ ...options, runtimeProfile: source === "runtime" ? record : undefined });
    expect(result.outcome).toBe("ERROR");
    if (result.outcome === "ERROR") expect(result.error).toContain("barStateMachine");
    expect(decideV2Entry).not.toHaveBeenCalled();
    expect(evaluateChartSignalQuality).not.toHaveBeenCalled();
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(recordEngineJournalEntry).not.toHaveBeenCalled();
    if (source === "runtime") expect(getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
  });

  it("uses a validated pinned snapshot without resolving the active profile again", async () => {
    const pinned = { ...profile, quality: { ...profile.quality, minScoreSupportive: 77 } };
    expect((await runV2AutonomousChartSignalForSymbol({ ...options, runtimeProfile: pinnedRecord(pinned) })).outcome).toBe("BLOCKED");
    expect(getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(decideV2Entry).toHaveBeenCalledWith(expect.objectContaining({ profile: expect.objectContaining({ profileVersionId: pinned.profileVersionId, quality: expect.objectContaining({ minScoreSupportive: 77 }) }) }));
    expect(prisma.account.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: options.accountId, userId: options.userId, mode: "SANDBOX" } }));
    expect(prisma.tradingProfile.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: pinned.profileId, userId: options.userId, accountId: options.accountId } }));
  });

  it("rejects a runtime record belonging to another user before any persistence reads", async () => {
    const record = pinnedRecord();
    record.profile.userId = "another-user";
    expect(await runV2AutonomousChartSignalForSymbol({ ...options, runtimeProfile: record })).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"] });
    expect(prisma.account.findFirst).not.toHaveBeenCalled();
    expect(getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(marketDataService.getQuote).not.toHaveBeenCalled();
  });

  it.each(["account", "tradingProfile", "tradingProfileVersion"] as const)("rejects a pinned snapshot when %s validation fails", async (model) => {
    vi.mocked(prisma[model].findFirst).mockResolvedValueOnce(null);
    expect(await runV2AutonomousChartSignalForSymbol({ ...options, runtimeProfile: pinnedRecord(profile) })).toMatchObject({ outcome: "BLOCKED", reasonCodes: [model === "account" ? "ACCOUNT_UNSUPPORTED_OR_MISSING" : "PROFILE_ACCOUNT_MISMATCH_OR_STALE"] });
    expect(getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    if (model === "account") expect(marketDataService.getQuote).not.toHaveBeenCalled();
    expect(decideV2Entry).not.toHaveBeenCalled();
  });

  it("fails closed without structural inputs instead of using percentage fallbacks", async () => {
    vi.mocked(selectChartEntrySignal).mockReturnValue({ action: "ENTER", signal: { ...signal, evidence: {} } } as never);
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(scoreInput), regime } as never);
    expect(await runV2AutonomousChartSignalForSymbol(options)).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["PLAN_INPUT_UNAVAILABLE"] });
    expect(evaluateChartSignalQuality).not.toHaveBeenCalled();
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("records actual profile, stable codes, scorer input and factor evidence", async () => {
    const result = await runV2AutonomousChartSignalForSymbol(options);
    expect(result.outcome).toBe("BLOCKED");
    expect(recordRejectedTrigger).toHaveBeenCalledWith(expect.objectContaining({
      profileVersionId: "research.v38", reasonCodes: ["SCORE_INELIGIBLE"],
      failedThresholds: expect.objectContaining({
        scorerAtrInput: 0.008, scoreIneligible: true, "score.volatility.atrPct": 0.008,
        minScoreSupportive: profile.quality.minScoreSupportive, explanation: "ATR below floor",
      }),
    }));
    expect(evaluateChartSignalQuality).not.toHaveBeenCalled();
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("persists quality R:R and stop measurements without rebuilding a bracket", async () => {
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(scoreInput), regime } as never);
    vi.mocked(evaluateChartSignalQuality).mockReturnValue({
      passed: false, rejectedReasons: ["REWARD_RISK_BELOW_MINIMUM", "STOP_DISTANCE_BELOW_MINIMUM"], score: 50,
      factors: [{ name: "bracket", score: 0, max: 20, reasons: [], evidence: {
        atr14: 0.2, riskDistance: 0.1, rewardRisk: 2, minRewardRisk: 2.25, minStopBps: 150,
      } }],
    } as never);
    const result = await runV2AutonomousChartSignalForSymbol(options);
    expect(result.outcome).toBe("QUALITY_REJECTED");
    expect(recordRejectedTrigger).toHaveBeenCalledWith(expect.objectContaining({
      profileVersionId: "research.v38", reasonCodes: ["REWARD_RISK_BELOW_MINIMUM", "STOP_DISTANCE_BELOW_MINIMUM"],
      failedThresholds: expect.objectContaining({
        entryPrice: 10, stopPrice: 9.9, targetPrice: 10.2, barCount: 30,
        "bracket.atr14": 0.2, "bracket.rewardRisk": 2, "bracket.minRewardRisk": 2.25,
      }),
    }));
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("captures numerical evidence from the real quality evaluator", async () => {
    const actual = await vi.importActual<typeof import("@/lib/trading-engine/chart-signal-entry")>("@/lib/trading-engine/chart-signal-entry");
    const testProfile = { ...profile, quality: { ...profile.quality, minRewardRisk: 2.25 } };
    vi.mocked(getOrCreateActiveTradingProfile).mockResolvedValue({ snapshot: testProfile } as never);
    const eligibleInput = { ...scoreInput, atrPct: 0.8 };
    vi.mocked(buildV2ScoreInput).mockReturnValue(eligibleInput);
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(eligibleInput), regime } as never);
    vi.mocked(evaluateChartSignalQuality).mockImplementation(actual.evaluateChartSignalQuality);
    expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("QUALITY_REJECTED");
    const recorded = vi.mocked(recordRejectedTrigger).mock.calls[0][0];
    expect(recorded.reasonCodes).toContain("REWARD_RISK_BELOW_MINIMUM");
    expect(recorded.failedThresholds["planPrices.rewardRisk"]).toBeCloseTo(2);
    expect(recorded.failedThresholds["planPrices.atr14"]).toBeCloseTo(0.2);
    expect(recorded.failedThresholds["planPrices.minRewardRisk"]).toBe(2.25);
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("attributes a consecutive-loss rejection to the resolved profile", async () => {
    vi.mocked(monitorAccountConsecutiveLosses).mockResolvedValue({ outcome: "HALTED", consecutiveLosses: 3 } as never);
    expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("BLOCKED");
    expect(recordRejectedTrigger).toHaveBeenCalledWith(expect.objectContaining({
      profileVersionId: "research.v38", reasonCodes: ["CONSECUTIVE_LOSS_HALTED"],
    }));
    expect(decideV2Entry).not.toHaveBeenCalled();
    expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("preserves quality rejection when its journal fails", async () => {
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(scoreInput), regime } as never);
    vi.mocked(evaluateChartSignalQuality).mockReturnValue({ passed: false, rejectedReasons: ["REWARD_RISK_BELOW_MINIMUM"], factors: [], score: 0 });
    vi.mocked(recordRejectedTrigger).mockRejectedValue(new Error("audit down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("QUALITY_REJECTED");
      expect(log).toHaveBeenCalledOnce();
      expect(executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("reports rejection journal failures without changing the rejection", async () => {
    vi.mocked(recordRejectedTrigger).mockRejectedValue(new Error("database down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("BLOCKED");
      expect(log).toHaveBeenCalledWith("V2 rejection audit persistence failed", expect.objectContaining({ error: "database down" }));
    } finally { log.mockRestore(); }
  });

  it("does not report a created order as retryable ERROR when its audit fails", async () => {
    vi.mocked(decideV2Entry).mockReturnValue({ outcome: "TRADE_PLANNED", score: computeMomentumScore(scoreInput), regime } as never);
    vi.mocked(evaluateChartSignalQuality).mockReturnValue({ passed: true, rejectedReasons: [], factors: [], score: 100 });
    vi.mocked(executeAutonomousPaperEntryFromChartSignal).mockResolvedValue({ outcome: "ENTRY_CREATED" } as never);
    vi.mocked(recordEngineJournalEntry).mockRejectedValue(new Error("audit down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await runV2AutonomousChartSignalForSymbol(options)).outcome).toBe("ENTRY_CREATED");
      expect(executeAutonomousPaperEntryFromChartSignal).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith("V2 entry audit persistence failed after order creation", expect.objectContaining({ error: "audit down" }));
    } finally { log.mockRestore(); }
  });
});
