import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bar, Quote } from "@/lib/market-data/types";
import type { TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";

vi.hoisted(() => { process.env.STRATEGY_V2_ENABLED = "true"; });

vi.mock("@/lib/db", async () => {
  const { createV2SandboxStore } = await import("./fixtures/v2-sandbox-store");
  const store = createV2SandboxStore();
  return { prisma: store.prisma, sandboxStore: store };
});
vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getQuote: vi.fn(), getQuotes: vi.fn(), getBars: vi.fn() },
}));
// The only pure seam supplied: an actionable marker on the completed trigger
// candle. Selection, feature extraction, score, regime and all gates stay real.
vi.mock("@/lib/trading-engine/trade-candidate-markers", async (original) => ({
  ...await original<typeof import("@/lib/trading-engine/trade-candidate-markers")>(),
  detectTradeCandidateSignals: vi.fn(),
}));

import { marketDataService } from "@/lib/market-data/market-data-service";
import { detectTradeCandidateSignals } from "@/lib/trading-engine/trade-candidate-markers";
import { DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";
import { STRATEGY_V2_ID } from "@/lib/trading-engine/pipeline-contracts";
import { runV2AutonomousChartSignalForSymbol } from "@/lib/trading-engine/v2-runner-integration";
import { createAutonomousPaperEntry, executeAutonomousPaperEntryFromChartSignal } from "@/lib/trading-engine/autonomous-paper-engine";
import { reconcileAutonomousPaperFills } from "@/lib/trading-engine/autonomous-fill-reconciler";
import { buildV2ScoreInput } from "@/lib/trading-engine/v2-chart-features";
import { computeMomentumScore } from "@/lib/trading-engine/momentum-score";
import { buildMarketRegimeInputFromBars, classifyMarketRegime } from "@/lib/trading-engine/market-regime";
import { SimulatedFillEngine } from "@/lib/trading/fill-engine";
import { evaluateChartSignalQuality } from "@/lib/trading-engine/chart-signal-entry";
import { STRATEGY_CONTRACT_VERSION } from "@/lib/trading-engine/pipeline-contracts";
import type { createV2SandboxStore } from "./fixtures/v2-sandbox-store";

const { sandboxStore: store } = await import("@/lib/db") as unknown as {
  sandboxStore: ReturnType<typeof createV2SandboxStore>;
};
const AS_OF = new Date("2026-09-21T18:30:00.000Z");
const options = { userId: "fixture-user", accountId: "fixture-account", symbol: "BTE.TO", asOf: AS_OF, sessionId: "fixture-session" };
const profile = {
  ...DEFAULT_TRADING_PROFILE_V2,
  profileId: "fixture-profile", profileVersionId: "fixture-profile.v2",
  // The fixed-2R baseline, not a lowered gate. Default v2 quality is also 2R.
  quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minRewardRisk: 2 },
};
const boundaryProfile = profile;
const bars: Bar[] = Array.from({ length: 60 }, (_, i) => {
  const close = Number((9.51 + i * 0.01).toFixed(2));
  return {
    time: AS_OF.getTime() / 1000 - (60 - i) * 300,
    open: close - 0.04, high: close + 0.02, low: close - 0.18, close,
    volume: i === 59 ? 600_000 : 200_000,
  };
});
const dailyBars: Bar[] = Array.from({ length: 30 }, (_, i) => ({
  time: Date.UTC(2026, 7, 10 + i, 13, 30) / 1000,
  open: 9.5, high: 10.5, low: 9, close: 9.5, volume: 2_000_000,
}));
const gapBars: Bar[] = [
  { time: Date.UTC(2026, 8, 18, 13, 30) / 1000, open: 9.5, high: 10, low: 9, close: 9.5, volume: 2_000_000 },
  { time: Date.UTC(2026, 8, 21, 13, 30) / 1000, open: 9.5, high: 10.5, low: 9.4, close: 10.1, volume: 2_000_000 },
];
const signal: TradeCandidateSignal = {
  id: "momentum_breakout", direction: "in", strength: "strong", confidence: 95,
  time: bars[59].time, barIndex: 59,
  reasons: ["Completed bullish breakout with increasing volume"],
  evidence: { close: 10.1, support: 9.9, low: 9.9 },
};
function quote(price = 10.1): Quote {
  return {
    symbol: options.symbol, shortName: "Fixture", longName: "Offline fixture",
    price, previousClose: 9.5, change: price - 9.5, changePercent: (price / 9.5 - 1) * 100,
    open: 9.5, high: 10.5, low: 9.4, volume: 2_000_000,
    bidPrice: price - 0.005, askPrice: price + 0.005,
    currency: "CAD", exchange: "TOR", exchangeName: "Toronto", marketState: "REGULAR", updatedAt: new Date().toISOString(),
  };
}
function counts() {
  return Object.fromEntries(["tradePlanRecord", "order", "riskReservation", "tradeEpisode", "tradeOrderLeg", "fill", "fillAttribution", "transaction"].map((name) => [name, store.tables[name].length]));
}
async function enter() {
  const result = await runV2AutonomousChartSignalForSymbol(options);
  expect(result, JSON.stringify(result)).toMatchObject({ outcome: "ENTRY_CREATED", lifecycle: { outcome: "ENTRY_CREATED" } });
  if (result.outcome !== "ENTRY_CREATED" || result.lifecycle?.outcome !== "ENTRY_CREATED") throw new Error("Real entry pipeline did not create an entry");
  return result.lifecycle;
}

function fixtureQuality() {
  const quality = evaluateChartSignalQuality({
    signal, quote: quote(), bars, dailyBars, entryPrice: 10.1, stopPrice: 9.9, targetPrice: 10.5,
    profile: boundaryProfile, asOf: AS_OF, entryInterval: "5m", executionContext: "PAPER",
  });
  expect(quality.rejectedReasons).toEqual([]);
  expect(quality.passed).toBe(true);
  return quality;
}

// Independent downstream probe isolates the planner from upstream runner decisions.
// Only persisted upstream decision rows are seeded; risk approval, reservation,
// planning, order creation and everything after it run in actual production code.
async function downstreamEntry() {
  const quality = fixtureQuality();
  const score = computeMomentumScore(buildV2ScoreInput(signal, bars, quote()));
  const regime = classifyMarketRegime(buildMarketRegimeInputFromBars({ bars }));
  store.seed("setupSignalRecord", { id: "fixture-signal", profileVersionId: profile.profileVersionId, strategyVersionId: STRATEGY_V2_ID });
  store.seed("qualityDecisionRecord", { id: "fixture-quality", profileVersionId: profile.profileVersionId, outcome: "PASS", inputSnapshot: quality });
  const result = await createAutonomousPaperEntry({
    enabled: true, accountId: options.accountId, sessionId: options.sessionId, strategyVersionId: STRATEGY_V2_ID, asOf: AS_OF,
    risk: {
      candidate: { analysisId: "fixture-analysis", userId: options.userId, accountId: options.accountId, symbol: options.symbol, strategyVersion: STRATEGY_V2_ID, profileVersionId: profile.profileVersionId, barTime: new Date(signal.time * 1000).toISOString(), qualityPassed: quality.passed as true, score: score.total },
      account: { id: options.accountId, currency: "CAD", equity: "10000.0000", cashAvailable: "10000.0000" },
      proposedTrade: { symbol: options.symbol, direction: "long", entryPrice: "10.1000", stopPrice: "9.9000", targetPrice: "10.5000", latestPrice: "10.1000", estimatedSlippageBps: 10 },
      portfolio: { openPositionCount: 0, openRiskAmount: "0.0000", grossExposureAmount: "0.0000", symbolExposureAmount: "0.0000", sectorExposureAmount: "0.0000", dayRealizedPnl: "0.0000", currentDrawdownPct: 0, consecutiveLosses: 0 },
      liquidity: { averageDailyVolumeShares: 2_000_000 }, controls: { killSwitchActive: false, inputsStale: false }, profile: boundaryProfile, asOf: AS_OF.toISOString(),
    },
    planning: {
      signal: { contractVersion: STRATEGY_CONTRACT_VERSION, signalId: "fixture-signal", profileVersionId: profile.profileVersionId, strategyVersionId: STRATEGY_V2_ID, setup: "BREAKOUT", direction: "LONG", symbol: options.symbol, barTime: new Date(signal.time * 1000).toISOString(), state: "TRIGGERED", triggerPrice: "10.1000", invalidationPrice: "9.9000", targetPrice: "10.5000", expiresAt: new Date(AS_OF.getTime() + 600_000).toISOString(), evidence: [{ code: "FIXTURE_TRIGGER", passed: true, message: signal.reasons[0], measured: signal.evidence }] },
      qualityDecisionId: "fixture-quality", strategyVersionId: STRATEGY_V2_ID,
            regime: { contractVersion: STRATEGY_CONTRACT_VERSION, proxySymbol: "XIU.TO", regime: regime.regime, score: regime.score, asOf: AS_OF.toISOString() },
            gapBand: "NORMAL", exitModel: "FIXED_2R",
      market: { currentPrice: "10.1000" }, execution: { tickSize: "0.01", lotSize: 1 },
    },
  });
  expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
  if (result.outcome !== "ENTRY_CREATED") throw new Error("Real downstream engine entry failed");
  return result;
}

// This is a deterministic module integration test with MOCKED STORAGE, not an
// isolated PostgreSQL sandbox test. No Prisma client or market provider is loaded.
// It proves serial persistence/retry behavior, not constraints, isolation or locks.
describe("v2 sandbox lifecycle — real modules / stateful mocked persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.reset();
    vi.useFakeTimers();
    vi.setSystemTime(AS_OF);
    store.seed("account", { id: options.accountId, userId: options.userId, mode: "SANDBOX", currency: "CAD", cashBalance: "10000", initialBalance: "10000", reservedCash: "0", slippageBps: 0, active: true });
    store.seed("tradingProfileVersion", { id: profile.profileVersionId, profileId: profile.profileId, version: 2, status: "ACTIVE", schemaVersion: profile.schemaVersion, config: profile });
    store.seed("tradingProfile", { id: profile.profileId, userId: options.userId, accountId: options.accountId, name: profile.name, activeVersionId: profile.profileVersionId });
    store.seed("marketSession", { id: options.sessionId, venue: "XTSE", sessionDate: new Date("2026-09-21T00:00:00.000Z") });
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([signal]);
    vi.mocked(marketDataService.getQuote).mockResolvedValue(quote());
    vi.mocked(marketDataService.getQuotes).mockResolvedValue([quote()]);
    vi.mocked(marketDataService.getBars).mockImplementation(async (symbol, interval, range) => {
      if (![options.symbol, "XIU.TO"].includes(symbol)) throw new Error(`Unexpected fixture market symbol: ${symbol}`);
      return {
        bars: interval === "5m" ? bars : range === "5d" ? gapBars : dailyBars,
        meta: { symbol, currency: "CAD", exchange: "TOR", interval, range },
      };
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("frozen candles satisfy real ATR, momentum, supportive-regime and fixed-2R quality gates", () => {
    const input = buildV2ScoreInput(signal, bars, quote());
    expect(input.atrPct).toBeGreaterThan(0.35);
    expect(computeMomentumScore(input)).toMatchObject({ ineligible: false });
    expect(computeMomentumScore(input).total).toBeGreaterThanOrEqual(profile.quality.minScoreSupportive);
    expect(classifyMarketRegime(buildMarketRegimeInputFromBars({ bars })).regime).toBe("SUPPORTIVE");
    fixtureQuality();
  });

  it("persists real v2 risk/plan/reservation/order rows and does not duplicate them on serial retry", async () => {
    const input = buildV2ScoreInput(signal, bars, quote());
    expect(input.atrPct).toBeGreaterThan(0.35);
    expect(computeMomentumScore(input)).toMatchObject({ ineligible: false });
    expect(computeMomentumScore(input).total).toBeGreaterThanOrEqual(profile.quality.minScoreSupportive);
    expect(classifyMarketRegime(buildMarketRegimeInputFromBars({ bars })).regime).toBe("SUPPORTIVE");

    const entry = await enter();
    const plan = store.tables.tradePlanRecord[0];
    const risk = store.tables.riskDecisionRecord[0];
    const reservation = store.tables.riskReservation[0];
    expect(risk).toMatchObject({ outcome: "APPROVE", profileVersionId: profile.profileVersionId });
    expect(risk.approvedQty.gt(0)).toBe(true);
    expect(plan).toMatchObject({ id: entry.planId, accountId: options.accountId, profileVersionId: profile.profileVersionId, riskDecisionId: risk.id, status: "ACTIVE" });
    expect(plan.entryOrder.side).toBe("BUY");
    expect(plan.protectiveStop.side).toBe("SELL");
    expect(plan.targetOrder.side).toBe("SELL");
    expect(reservation).toMatchObject({ id: entry.reservationId, riskDecisionId: risk.id, status: "ACTIVE" });
    expect(reservation.quantity.equals(risk.approvedQty)).toBe(true);
    expect(store.tables.order[0]).toMatchObject({ id: entry.entryOrderId, status: "PENDING_NEW", accountId: options.accountId });
    expect(store.tables.order[0].qty.equals(reservation.quantity)).toBe(true);
    expect(store.tables.setupSignalRecord[0].strategyVersionId).toBe(STRATEGY_V2_ID);
    expect(store.tables.engineJournalEntry.some((r) => r.payload.regime === "SUPPORTIVE")).toBe(true);

    const before = counts();
    const repeated = await enter();
    expect(repeated).toMatchObject({ planId: entry.planId, entryOrderId: entry.entryOrderId, reservationId: entry.reservationId, tradeId: entry.tradeId });
    expect(counts()).toEqual(before);
    expect(store.tables.dailyRiskState[0].entriesApproved).toBe(1);
    expect(store.tables.riskDecisionRecord).toHaveLength(1);
    expect(store.prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), options.accountId);
  });

  it("fills a runner entry at a marketable ask, attaches stop protection, fills chart exit and releases risk once", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const entry = await enter();
    const engine = new SimulatedFillEngine();
    engine.setCommissionConfig({ perShare: 0, min: 0 });
    await engine.processNewOrder(entry.entryOrderId);
    await engine.processPendingOrders();
    expect(store.tables.fill).toHaveLength(0);
    expect(store.tables.order.find((r) => r.id === entry.entryOrderId)?.status).toBe("OPEN");
    // The original ask is above the buy limit; a later marketable ask permits the fill.
    vi.mocked(marketDataService.getQuote).mockResolvedValue(quote(10.09));
    vi.mocked(marketDataService.getQuotes).mockResolvedValue([quote(10.09)]);
    await engine.processPendingOrders();
    expect(errors).not.toHaveBeenCalled();
    const qty = store.tables.riskReservation[0].quantity;
    expect(store.tables.fill).toHaveLength(1);
    expect(store.tables.fillAttribution).toHaveLength(1);
    expect(store.tables.position[0].quantity.equals(qty)).toBe(true);
    expect(store.tables.riskReservation[0].status).toBe("CONSUMED");
    const stop = store.tables.order.find((r) => r.orderType === "STOP");
    expect(stop).toMatchObject({ side: "SELL", status: "PENDING_NEW" });
    await engine.processNewOrder(stop!.id);
    expect(store.tables.order.find((r) => r.id === stop!.id)?.status).toBe("OPEN");
    expect(stop?.qty.equals(qty)).toBe(true);
    expect(store.tables.tradeOrderLeg.find((r) => r.role === "PROTECTIVE_STOP")?.orderId).toBe(stop?.id);
    expect(store.tables.tradeEpisode[0].openedAt).toEqual(AS_OF);
    const afterFill = counts();
    await engine.processNewOrder(entry.entryOrderId);
    expect(await reconcileAutonomousPaperFills({ accountId: options.accountId })).toBe(0);
    expect(counts()).toEqual(afterFill);

    vi.setSystemTime(new Date(AS_OF.getTime() + 300_000));
    vi.mocked(marketDataService.getQuote).mockResolvedValue(quote(10.4));
    vi.mocked(marketDataService.getQuotes).mockResolvedValue([quote(10.4)]);
    const exitSignal: TradeCandidateSignal = { ...signal, direction: "out", reasons: ["Chart exit"] };
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([exitSignal]);
    const exit = await runV2AutonomousChartSignalForSymbol({ ...options, asOf: new Date() });
    expect(exit, JSON.stringify(exit)).toMatchObject({ outcome: "EXIT_CREATED" });
    if (exit.outcome !== "EXIT_CREATED" || exit.lifecycle.outcome !== "EXIT_CREATED") throw new Error("Real v2 runner did not create an exit");
    const repeatedExit = await runV2AutonomousChartSignalForSymbol({ ...options, asOf: new Date() });
    expect(repeatedExit).toMatchObject({ outcome: "EXIT_CREATED", lifecycle: { exitOrderId: exit.lifecycle.exitOrderId } });
    await engine.processNewOrder(exit.lifecycle.exitOrderId);
    expect(errors).not.toHaveBeenCalled();
    expect(store.tables.fill).toHaveLength(2);
    expect(store.tables.fillAttribution).toHaveLength(2);
    expect(store.tables.position).toHaveLength(0);
    expect(store.tables.tradeEpisode[0]).toMatchObject({ status: "CLOSED", exitReason: "emergency" });
    expect(store.tables.tradeEpisode[0].realizedPnl.gt(0)).toBe(true);
    expect(store.tables.tradePlanRecord[0].status).toBe("COMPLETED");
    expect(store.tables.order.find((r) => r.id === stop?.id)?.status).toBe("CANCELED");
    expect(store.tables.riskReservation[0].status).toBe("RELEASED");
    expect(store.tables.dailyRiskState[0].openRiskAmount.toFixed(4)).toBe("0.0000");
    expect(store.tables.dailyRiskState[0].grossExposureAmount.toFixed(4)).toBe("0.0000");
    const closed = counts();
    await engine.processNewOrder(exit.lifecycle.exitOrderId);
    expect(await reconcileAutonomousPaperFills({ accountId: options.accountId })).toBe(0);
    expect(counts()).toEqual(closed);
    expect(store.tables.engineJournalEntry.filter((r) => r.eventType === "RISK_RELEASED")).toHaveLength(1);
  });

  it("independently exercises the real downstream planner with persisted upstream decisions", async () => {
    await downstreamEntry();
    expect(store.tables.tradePlanRecord).toHaveLength(1);
    expect(store.tables.riskReservation).toHaveLength(1);
  });

  it("prepared chart-entry wiring accepts the real quality result and reaches the real planner", async () => {
    const result = await executeAutonomousPaperEntryFromChartSignal({
      ...options, analysisId: "fixture-prepared-analysis", signal, quality: fixtureQuality(), quote: quote(), bars, dailyBars,
      tradingProfile: boundaryProfile,
            planner: { entryPrice: 10.1, stopLossPrice: 9.9, targetPrice: 10.5, direction: "long", targetProfitPercent: 0.4 / 10.1 * 100, maxLossPercent: 0.2 / 10.1 * 100, riskRewardRatio: 2 }, enabled: true,
    });
    expect(result, JSON.stringify(result)).toMatchObject({ outcome: "ENTRY_CREATED" });
    expect(store.tables.setupSignalRecord[0].strategyVersionId).toBe(STRATEGY_V2_ID);
  });

  it("activates the real consecutive-loss lock and persists one rejection across retries", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    store.seed("dailyRiskState", { accountId: options.accountId, sessionId: options.sessionId, consecutiveLosses: 3 });
    for (let i = 0; i < 2; i++) {
      expect(await runV2AutonomousChartSignalForSymbol(options)).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["CONSECUTIVE_LOSS_HALTED"] });
    }
    expect(store.tables.engineKillSwitch).toHaveLength(1);
    expect(store.tables.engineKillSwitch[0]).toMatchObject({ active: true, reasonCode: "ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED" });
    expect(store.tables.rejectedTrigger, JSON.stringify(errors.mock.calls)).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    expect(store.tables.tradePlanRecord).toHaveLength(0);
    expect(store.tables.order).toHaveLength(0);
    expect(store.tables.riskReservation).toHaveLength(0);
  });

  it("retains created rows when the post-entry v2 audit fails and retry creates no duplicates", async () => {
    store.failAudit("v2-trend-planned:");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const entry = await enter();
    expect(errors).toHaveBeenCalledWith("V2 entry audit persistence failed after order creation", expect.objectContaining({ error: "fixture audit unavailable" }));
    const before = counts();
    store.failAudit(null);
    expect(await enter()).toMatchObject({ planId: entry.planId, entryOrderId: entry.entryOrderId });
    expect(counts()).toEqual(before);
    expect(store.tables.engineJournalEntry.filter((r) => r.idempotencyKey.startsWith("v2-trend-planned:"))).toHaveLength(1);
  });
});
