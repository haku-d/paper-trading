import { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STRATEGY_CONTRACT_VERSION } from "@/lib/trading-engine/pipeline-contracts";
import { RiskEvaluationInput } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";
import { TradePlanningInput } from "@/lib/trading-engine/trade-planning";
import { type Bar } from "@/lib/market-data/types";
import * as riskEvaluation from "@/lib/trading-engine/risk-evaluation";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  queryRawUnsafe: vi.fn(),
  tradeEpisodeUpsert: vi.fn(),
  tradeEpisodeUpdate: vi.fn(),
  tradePlanUpdateMany: vi.fn(),
  riskDecisionRecordUpsert: vi.fn(),
  tradePlanRecordUpsert: vi.fn(),
  tradePlanRecordFindFirst: vi.fn(),
  orderUpsert: vi.fn(),
  orderFindUnique: vi.fn(),
  orderFindMany: vi.fn(),
  tradeEpisodeFindUnique: vi.fn(),
  tradeEpisodeFindFirst: vi.fn(),
  positionFindUnique: vi.fn(),
  tradeOrderLegUpsert: vi.fn(),
  accountFindUnique: vi.fn(),
  positionFindMany: vi.fn(),
  riskReservationAggregate: vi.fn(),
  riskReservationFindUnique: vi.fn(),
  dailyRiskStateFindFirst: vi.fn(),
  strategyVersionUpsert: vi.fn(),
  riskPolicyVersionUpsert: vi.fn(),
  tradingProfileVersionFindUnique: vi.fn(),
  tradingProfileFindFirst: vi.fn(),
  getOrCreateActiveTradingProfile: vi.fn(),
  setupSignalRecordUpsert: vi.fn(),
  scoreCardRecordUpsert: vi.fn(),
  qualityDecisionRecordUpsert: vi.fn(),
  marketSessionUpsert: vi.fn(),
  tradeOrderLegFindFirst: vi.fn(),
  getEngineExecutionPermissions: vi.fn(),
  reserveRiskForApprovedDecision: vi.fn(),
  releaseRiskReservation: vi.fn(),
  expireRiskReservations: vi.fn(),
  createOrLinkTradeEpisodeForPlan: vi.fn(),
  applyOcoExitFill: vi.fn(),
  journalSignalTriggered: vi.fn(),
  journalTradeRejected: vi.fn(),
  journalTradePlanned: vi.fn(),
  journalOrderEvent: vi.fn(),
  journalTradeCompleted: vi.fn(),
  journalRiskReleased: vi.fn(),
  journalProtectionInterrupted: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
    $queryRawUnsafe: mocks.queryRawUnsafe,
    riskDecisionRecord: { upsert: mocks.riskDecisionRecordUpsert },
    tradePlanRecord: { updateMany: mocks.tradePlanUpdateMany, upsert: mocks.tradePlanRecordUpsert, findFirst: mocks.tradePlanRecordFindFirst },
    order: { upsert: mocks.orderUpsert, findUnique: mocks.orderFindUnique, findMany: mocks.orderFindMany },
    tradeEpisode: { upsert: mocks.tradeEpisodeUpsert, update: mocks.tradeEpisodeUpdate, findUnique: mocks.tradeEpisodeFindUnique, findFirst: mocks.tradeEpisodeFindFirst },
    account: { findUnique: mocks.accountFindUnique },
    position: { findMany: mocks.positionFindMany, findUnique: mocks.positionFindUnique },
    riskReservation: { aggregate: mocks.riskReservationAggregate, findUnique: mocks.riskReservationFindUnique },
    dailyRiskState: { findFirst: mocks.dailyRiskStateFindFirst },
    strategyVersion: { upsert: mocks.strategyVersionUpsert },
    riskPolicyVersion: { upsert: mocks.riskPolicyVersionUpsert },
    tradingProfileVersion: { findUnique: mocks.tradingProfileVersionFindUnique },
    tradingProfile: { findFirst: mocks.tradingProfileFindFirst },
    setupSignalRecord: { upsert: mocks.setupSignalRecordUpsert },
    scoreCardRecord: { upsert: mocks.scoreCardRecordUpsert },
    qualityDecisionRecord: { upsert: mocks.qualityDecisionRecordUpsert },
    marketSession: { upsert: mocks.marketSessionUpsert },
    tradeOrderLeg: { findFirst: mocks.tradeOrderLegFindFirst, upsert: mocks.tradeOrderLegUpsert },
  },
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: mocks.getOrCreateActiveTradingProfile,
}));

vi.mock("@/lib/trading-engine/risk-reservations", () => ({
  getEngineExecutionPermissions: mocks.getEngineExecutionPermissions,
  reserveRiskForApprovedDecision: mocks.reserveRiskForApprovedDecision,
  releaseRiskReservation: mocks.releaseRiskReservation,
  expireRiskReservations: mocks.expireRiskReservations,
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalSignalTriggered: mocks.journalSignalTriggered,
  journalTradeRejected: mocks.journalTradeRejected,
  journalTradePlanned: mocks.journalTradePlanned,
  journalOrderEvent: mocks.journalOrderEvent,
  journalTradeCompleted: mocks.journalTradeCompleted,
  journalRiskReleased: mocks.journalRiskReleased,
  journalProtectionInterrupted: mocks.journalProtectionInterrupted,
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trading-engine/trade-lifecycle")>();
  return {
    ...actual,
    createOrLinkTradeEpisodeForPlan: mocks.createOrLinkTradeEpisodeForPlan,
    applyOcoExitFill: mocks.applyOcoExitFill,
  };
});

import { prisma } from "@/lib/db";

import {
  attachProtectionForEntryFill,
  closeAutonomousPaperTrade,
  createAutonomousPaperEntry,
  deriveChartSignalPrices,
  executeAutonomousPaperEntryFromAnalysis,
  executeAutonomousPaperEntryFromChartSignal,
  executeAutonomousPaperExitFromChartSignal,
} from "@/lib/trading-engine/autonomous-paper-engine";

const asOf = new Date("2026-09-08T14:00:00.000Z");

function chartDailyBars(count = 20): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: asOf.getTime() / 1000 - (count - index) * 86_400,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume: 1_000_000,
  }));
}

function chartEntryInput(): Parameters<typeof executeAutonomousPaperEntryFromChartSignal>[0] {
  return {
    userId: "user-1",
    accountId: "account-1",
    symbol: "SHOP.TO",
    analysisId: "chart-analysis-1",
    signal: {
      id: "momentum_breakout", direction: "in", time: asOf.getTime() / 1000 - 120,
      barIndex: 10, strength: "strong", confidence: 85, reasons: ["2m momentum breakout"],
      evidence: { close: 12.6, compressedLow: 12.3 },
    },
    quality: { passed: true, rejectedReasons: [], score: 88, factors: [] },
    quote: {
      symbol: "SHOP.TO", shortName: "Shopify", longName: "Shopify Inc.",
      price: 12.6, previousClose: 12, change: 0.6, changePercent: 5,
      open: 12, high: 12.8, low: 11.9, volume: 1_000_000, currency: "CAD",
      exchange: "TOR", exchangeName: "Toronto", marketState: "REGULAR", updatedAt: asOf.toISOString(),
    },
    bars: [{ time: asOf.getTime() / 1000 - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
    dailyBars: chartDailyBars(),
    tradingProfile: DEFAULT_TRADING_PROFILE,
    asOf,
    enabled: true,
  };
}

function baseRiskInput(overrides: Partial<RiskEvaluationInput> = {}): RiskEvaluationInput {
  return {
    candidate: {
      analysisId: "analysis-1",
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      strategyVersion: "rules-mvp-1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      barTime: "2026-09-08T13:55:00.000Z",
      qualityPassed: true,
      score: 82,
    },
    account: {
      id: "account-1",
      currency: "CAD",
      equity: "100000.0000",
      cashAvailable: "100000.0000",
    },
    proposedTrade: {
      symbol: "SHOP.TO",
      direction: "long",
      entryPrice: "12.6000",
      stopPrice: "12.3100",
      targetPrice: "13.2000",
      latestPrice: "12.5900",
      estimatedSlippageBps: 10,
    },
    portfolio: {
      openPositionCount: 0,
      openRiskAmount: "0.0000",
      grossExposureAmount: "0.0000",
      symbolExposureAmount: "0.0000",
      sectorExposureAmount: "0.0000",
      dayRealizedPnl: "0.0000",
      currentDrawdownPct: 0,
      consecutiveLosses: 0,
    },
    liquidity: { averageDailyVolumeShares: 1_000_000 },
    controls: { killSwitchActive: false, inputsStale: false },
    profile: DEFAULT_TRADING_PROFILE,
    asOf: asOf.toISOString(),
    ...overrides,
  };
}

const planningInput: Omit<TradePlanningInput, "riskDecision" | "profile" | "asOf"> = {
  signal: {
    contractVersion: STRATEGY_CONTRACT_VERSION,
    signalId: "signal-1",
    profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
    strategyVersionId: "rules-mvp-1",
    setup: "BREAKOUT",
    direction: "LONG",
    symbol: "SHOP.TO",
    barTime: "2026-09-08T13:55:00.000Z",
    state: "TRIGGERED",
    triggerPrice: "12.6030",
    invalidationPrice: "12.3040",
    targetPrice: "13.2030",
    expiresAt: "2026-09-08T14:05:00.000Z",
    evidence: [{ code: "SETUP_BREAKOUT_TRIGGERED", passed: true, message: "Breakout triggered", measured: {} }],
  },
  qualityDecisionId: "quality-1",
  strategyVersionId: "rules-mvp-1",
  gapBand: "NORMAL",
  exitModel: "FIXED_2R",
  market: { currentPrice: "12.5900" },
  execution: { tickSize: "0.01", lotSize: 1 },
};

function seedHappyPathMocks() {
  mocks.transaction.mockImplementation(async (cb) => cb(prisma));
  mocks.queryRawUnsafe.mockResolvedValue([{ id: "trade-1" }]);
  mocks.tradeEpisodeUpsert.mockResolvedValue({ id: "trade-1" });
  mocks.tradeEpisodeUpdate.mockResolvedValue({ id: "trade-1" });
  mocks.tradePlanRecordFindFirst.mockResolvedValue(null);
  mocks.orderFindUnique.mockResolvedValue(null);
  mocks.orderFindMany.mockResolvedValue([]);
  mocks.tradeEpisodeFindUnique.mockResolvedValue({ id: "trade-1", planId: "plan-record-1", accountId: "account-1", symbol: "SHOP.TO", status: "OPEN", orderLegs: [] });
  mocks.tradeEpisodeFindFirst.mockResolvedValue({ id: "trade-1", planId: "plan-record-1", orderLegs: [] });
  mocks.positionFindUnique.mockResolvedValue({ quantity: new Decimal("40") });
  mocks.tradeOrderLegUpsert.mockResolvedValue({ id: "exit-leg-1" });
  mocks.getEngineExecutionPermissions.mockResolvedValue({
    entriesAllowed: true,
    entryCancellationAllowed: true,
    exitProtectionAllowed: true,
    reasonCodes: [],
  });
  mocks.riskDecisionRecordUpsert.mockResolvedValue({ id: "risk-decision-record-1" });
  mocks.reserveRiskForApprovedDecision.mockResolvedValue({
    outcome: "RESERVED",
    reservation: { id: "reservation-1" },
    created: true,
  });
  mocks.tradePlanRecordUpsert.mockResolvedValue({ id: "plan-record-1" });
  mocks.orderUpsert.mockResolvedValue({ id: "entry-order-1" });
  mocks.createOrLinkTradeEpisodeForPlan.mockResolvedValue({ id: "trade-1" });
  mocks.accountFindUnique.mockResolvedValue({
    id: "account-1",
    userId: "user-1",
    mode: "SANDBOX",
    currency: "CAD",
    cashBalance: new Decimal("100000.0000"),
    reservedCash: new Decimal("0"),
    initialBalance: new Decimal("100000.0000"),
  });
  mocks.positionFindMany.mockResolvedValue([]);
  mocks.riskReservationAggregate.mockResolvedValue({ _sum: { riskAmount: null } });
  mocks.riskReservationFindUnique.mockResolvedValue({
    id: "reservation-1", status: "ACTIVE", accountId: "account-1", riskDecisionId: "risk-decision-record-1", symbol: "SHOP.TO",
  });
  mocks.expireRiskReservations.mockResolvedValue(0);
  mocks.dailyRiskStateFindFirst.mockResolvedValue(null);
  mocks.strategyVersionUpsert.mockImplementation(async (args: { create: { id: string } }) => ({ id: args.create.id }));
  mocks.riskPolicyVersionUpsert.mockImplementation(async (args: { create: { id: string } }) => ({ id: args.create.id }));
  mocks.tradingProfileVersionFindUnique.mockResolvedValue({ id: DEFAULT_TRADING_PROFILE.profileVersionId, profileId: DEFAULT_TRADING_PROFILE.profileId });
    mocks.tradingProfileFindFirst.mockResolvedValue({ id: DEFAULT_TRADING_PROFILE.profileId });
  mocks.getOrCreateActiveTradingProfile.mockResolvedValue({
    snapshot: {
      ...DEFAULT_TRADING_PROFILE,
      profileId: "profile-1",
      profileVersionId: "profile-version-1",
    },
  });
  mocks.setupSignalRecordUpsert.mockResolvedValue({ id: "signal-record-1" });
  mocks.scoreCardRecordUpsert.mockResolvedValue({ id: "score-card-record-1" });
  mocks.qualityDecisionRecordUpsert.mockResolvedValue({ id: "quality-record-1" });
  mocks.marketSessionUpsert.mockResolvedValue({ id: "market-session-1" });
  mocks.tradeOrderLegFindFirst.mockResolvedValue(null);
  mocks.journalProtectionInterrupted.mockResolvedValue({ id: "journal-protection-interrupted-1" });
}

function seedPersistedEntry(reservationStatus = "ACTIVE") {
  const plan = mocks.tradePlanRecordUpsert.mock.calls[0][0].create;
  const risk = mocks.riskDecisionRecordUpsert.mock.calls[0][0].create;
  mocks.tradePlanRecordFindFirst.mockResolvedValue({
    ...plan, id: "plan-record-1",
    riskDecision: {
      ...risk, id: "risk-decision-record-1", approvedQty: new Decimal(risk.approvedQty),
      riskAmount: new Decimal(risk.riskAmount), buyingPowerRequired: new Decimal(risk.buyingPowerRequired),
      reservation: { id: "reservation-1", accountId: "account-1", status: reservationStatus },
    },
  });
  mocks.orderFindUnique.mockResolvedValue({ ...mocks.orderUpsert.mock.calls[0][0].create, id: "entry-order-1" });
}

const checkpointInput = () => ({
  enabled: true, accountId: "account-1", sessionId: "session-1", strategyVersionId: "rules-mvp-1",
  risk: baseRiskInput(), planning: planningInput, asOf,
});

describe("autonomous paper engine checkpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedHappyPathMocks();
  });

  it.each([
    "setupSignalRecordUpsert", "scoreCardRecordUpsert", "qualityDecisionRecordUpsert", "riskDecisionRecordUpsert",
  ] as const)("recovers a concurrent unique-key winner at %s by retrying once", async (model) => {
    const operation = mocks[model];
    operation.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Concurrent insert", {
      code: "P2002", clientVersion: "6.3.1",
    }));
    const result = await executeAutonomousPaperEntryFromChartSignal(chartEntryInput());
    expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
    expect(operation).toHaveBeenCalledTimes(2);
    expect(operation.mock.calls[1]).toEqual(operation.mock.calls[0]);
    expect(mocks.reserveRiskForApprovedDecision).toHaveBeenCalledOnce();
    expect(mocks.orderUpsert).toHaveBeenCalledOnce();
  });

  it.each(["P2002", "P2003"])("does not hide repeated unique failures or other persistence errors (%s)", async (code) => {
    const error = new Prisma.PrismaClientKnownRequestError("Persistence failure", { code, clientVersion: "6.3.1" });
    mocks.setupSignalRecordUpsert.mockRejectedValue(error);
    await expect(executeAutonomousPaperEntryFromChartSignal(chartEntryInput())).rejects.toBe(error);
    expect(mocks.setupSignalRecordUpsert).toHaveBeenCalledTimes(code === "P2002" ? 2 : 1);
    expect(mocks.reserveRiskForApprovedDecision).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it.each(["ACTIVE", "CONSUMED", "RELEASED"])("recovers the original entry on changed-price retry with %s risk without replanning", async (status) => {
    const first = await createAutonomousPaperEntry(checkpointInput());
    seedPersistedEntry(status);
    vi.clearAllMocks();
    mocks.getEngineExecutionPermissions.mockResolvedValue({ entriesAllowed: false, reasonCodes: ["KILL_SWITCH"] });
    const input = checkpointInput();
    const retried = await createAutonomousPaperEntry({
      ...input, enabled: false, asOf: new Date(asOf.getTime() + 30 * 60_000),
      planning: { ...planningInput, market: { currentPrice: "14.0000" } },
      risk: { ...input.risk, proposedTrade: { ...input.risk.proposedTrade, latestPrice: "14.0000" }, portfolio: { ...input.risk.portfolio, openPositionCount: 100 } },
    });
    expect(retried).toMatchObject({ outcome: "ENTRY_CREATED", planId: "plan-record-1", tradeId: "trade-1", entryOrderId: "entry-order-1", reservationId: "reservation-1" });
    expect(retried).toEqual(first);
    expect(mocks.reserveRiskForApprovedDecision).not.toHaveBeenCalled();
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
    expect(mocks.riskDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.tradePlanRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
    expect(mocks.getEngineExecutionPermissions).not.toHaveBeenCalled();
  });

  it("recovers a prepared-entry retry before expiring its backing reservation", async () => {
    const first = await executeAutonomousPaperEntryFromChartSignal(chartEntryInput());
    expect(first?.outcome).toBe("ENTRY_CREATED");
    seedPersistedEntry();
    vi.clearAllMocks();
    const result = await executeAutonomousPaperEntryFromChartSignal({
      ...chartEntryInput(), asOf: new Date(asOf.getTime() + 30 * 60_000),
      prices: { entryPrice: 14, stopPrice: 13, targetPrice: 16 },
    });
    expect(result).toMatchObject({ outcome: "ENTRY_CREATED", entryOrderId: "entry-order-1" });
    expect(mocks.expireRiskReservations).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
  });

  it("does not release or replan a reservation owned by another in-progress attempt", async () => {
    mocks.reserveRiskForApprovedDecision.mockResolvedValueOnce({ outcome: "RESERVED", reservation: { id: "reservation-1", status: "ACTIVE" }, created: false });
    expect(await createAutonomousPaperEntry({ ...checkpointInput(), planning: { ...planningInput, market: { currentPrice: "14.0000" } } })).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["ENTRY_RESERVATION_ALREADY_IN_PROGRESS"] });
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
    expect(mocks.tradePlanRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("does not create an order when a planning-rejected reservation is retried", async () => {
    mocks.reserveRiskForApprovedDecision.mockResolvedValueOnce({ outcome: "RESERVED", reservation: { id: "reservation-1" }, created: true });
    expect(await createAutonomousPaperEntry({ ...checkpointInput(), planning: { ...planningInput, market: { currentPrice: "14.0000" } } })).toMatchObject({ outcome: "PLANNING_REJECTED" });
    mocks.reserveRiskForApprovedDecision.mockResolvedValueOnce({ outcome: "REJECTED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"] });
    expect(await createAutonomousPaperEntry(checkpointInput())).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"] });
    expect(mocks.releaseRiskReservation).toHaveBeenCalledOnce();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("locks the account and rechecks ACTIVE capacity before making an executable entry", async () => {
    let inTransaction = false;
    let locked = false;
    mocks.transaction.mockImplementation(async (cb) => {
      inTransaction = true;
      try { return await cb(prisma); } finally { inTransaction = false; }
    });
    mocks.queryRawUnsafe.mockImplementation(async (query, accountId) => {
      expect(inTransaction).toBe(true);
      expect(query).toBe('SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE');
      expect(accountId).toBe("account-1");
      locked = true;
      return [{ id: accountId }];
    });
    mocks.riskReservationFindUnique.mockImplementation(async () => {
      expect(inTransaction && locked).toBe(true);
      return { id: "reservation-1", status: "ACTIVE", accountId: "account-1", riskDecisionId: "risk-decision-record-1", symbol: "SHOP.TO" };
    });
    expect(await createAutonomousPaperEntry(checkpointInput())).toMatchObject({ outcome: "ENTRY_CREATED" });
    expect(mocks.queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(mocks.riskReservationFindUnique.mock.invocationCallOrder[0]);
    expect(mocks.riskReservationFindUnique.mock.invocationCallOrder[0]).toBeLessThan(mocks.tradePlanRecordUpsert.mock.invocationCallOrder[0]);
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ side: "BUY", reservedCash: new Decimal("0") }),
      update: expect.objectContaining({ reservedCash: new Decimal("0") }),
    }));
  });

  it.each(["EXPIRED", "RELEASED", "CONSUMED", "MISSING"])("does not create an entry when %s capacity wins the race before the account lock", async (status) => {
    let committedExpiry = false;
    mocks.queryRawUnsafe.mockImplementation(async () => { committedExpiry = true; return [{ id: "account-1" }]; });
    mocks.riskReservationFindUnique.mockImplementation(async () => {
      expect(committedExpiry).toBe(true);
      return status === "MISSING" ? null : { id: "reservation-1", accountId: "account-1", riskDecisionId: "risk-decision-record-1", symbol: "SHOP.TO", status };
    });
    expect(await createAutonomousPaperEntry(checkpointInput())).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"] });
    expect(mocks.tradePlanRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
    expect(mocks.tradeOrderLegUpsert).not.toHaveBeenCalled();
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
  });

  it.each(["tradePlanRecordUpsert", "orderUpsert"] as const)("compensates a new reservation on pre-order %s failure", async (operation) => {
    mocks[operation].mockRejectedValueOnce(new Error("write failed"));
    await expect(createAutonomousPaperEntry(checkpointInput())).rejects.toThrow("write failed");
    expect(mocks.releaseRiskReservation).toHaveBeenCalledOnce();
    expect(mocks.releaseRiskReservation).toHaveBeenCalledWith(expect.objectContaining({ reason: "ENTRY_CREATION_FAILED", reservationId: "reservation-1" }));
    expect(mocks.createOrLinkTradeEpisodeForPlan).not.toHaveBeenCalled();
  });

  it("recovers a fully committed entry after a lost transaction response without releasing risk", async () => {
    mocks.transaction.mockImplementationOnce(async (cb) => {
      await cb(prisma);
      seedPersistedEntry();
      throw new Error("commit response lost");
    });
    expect(await createAutonomousPaperEntry(checkpointInput())).toMatchObject({ outcome: "ENTRY_CREATED", entryOrderId: "entry-order-1" });
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
  });

  it("retains risk when transaction commit outcome cannot be read", async () => {
    mocks.transaction.mockRejectedValueOnce(new Error("commit response lost"));
    mocks.orderFindUnique.mockRejectedValueOnce(new Error("lookup down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await createAutonomousPaperEntry(checkpointInput())).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["ENTRY_PERSISTENCE_OUTCOME_UNKNOWN"], reservationId: "reservation-1" });
      expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledOnce();
    } finally { log.mockRestore(); }
  });

  it.each(["entry", "exit", "stop"])("rolls back executable %s orders when lifecycle linkage fails", async (kind) => {
    const visibleOrders: unknown[] = [];
    mocks.transaction.mockImplementationOnce(async (cb) => {
      const staged: unknown[] = [];
      const tx = { ...prisma, order: { ...prisma.order, upsert: vi.fn(async (args) => { staged.push(args); return { id: "staged-order" }; }) } };
      const result = await cb(tx);
      visibleOrders.push(...staged);
      return result;
    });
    mocks.tradeOrderLegUpsert.mockRejectedValueOnce(new Error("link down"));
    const input = chartEntryInput();
    const action = kind === "entry" ? createAutonomousPaperEntry(checkpointInput()) : kind === "exit"
      ? executeAutonomousPaperExitFromChartSignal({ ...input, signal: { ...input.signal, direction: "out" } })
      : attachProtectionForEntryFill({ accountId: input.accountId, planId: "plan-record-1", tradeId: "trade-1", symbol: input.symbol, entryFilledQty: "40", currentProtectiveQty: "0", currentTargetQty: "0", protectiveStop: { role: "PROTECTIVE_STOP", idempotencyKey: "stop", side: "SELL", orderType: "STOP", timeInForce: "DAY", quantity: "40", stopPrice: "12" }, target: { role: "TARGET", idempotencyKey: "target", side: "SELL", orderType: "LIMIT", timeInForce: "DAY", quantity: "40", limitPrice: "13" } });
    await expect(action).rejects.toThrow("link down");
    expect(visibleOrders).toEqual([]);
    expect(mocks.journalOrderEvent).not.toHaveBeenCalled();
    if (kind === "entry") expect(mocks.releaseRiskReservation).toHaveBeenCalledOnce();
    else expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
  });

  it("contains exit audit failures after the exit order is created", async () => {
    mocks.journalOrderEvent.mockRejectedValueOnce(new Error("exit audit down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const input = chartEntryInput();
      expect(await executeAutonomousPaperExitFromChartSignal({ userId: input.userId, accountId: input.accountId, symbol: input.symbol, signal: { ...input.signal, id: "candle_pattern_exit", direction: "out" }, asOf })).toMatchObject({ outcome: "EXIT_CREATED", exitOrderId: "entry-order-1" });
      expect(log).toHaveBeenCalledWith("[AutonomousPaperEngine] Exit audit persistence failed after order creation", expect.objectContaining({ exitOrderId: "entry-order-1" }));
    } finally { log.mockRestore(); }
  });

  it("links a legacy pending exit without creating a second order", async () => {
    const input = chartEntryInput();
    mocks.orderFindMany.mockResolvedValueOnce([{ id: "legacy-exit", clientOrderId: "chart-exit:trade-1:old-marker" }]);
    expect(await executeAutonomousPaperExitFromChartSignal({ ...input, signal: { ...input.signal, direction: "out" } })).toMatchObject({ outcome: "EXIT_CREATED", exitOrderId: "legacy-exit" });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
    expect(mocks.tradeOrderLegUpsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ orderId: "legacy-exit" }) }));
  });

  it("serializes competing marker keys and rechecks the pending exit before writing", async () => {
    const input = chartEntryInput();
    const trade = { id: "trade-1", planId: "plan-record-1", accountId: input.accountId, symbol: input.symbol, status: "OPEN", orderLegs: [] as Array<{ role: string; orderId: string; order: { status: string } }> };
    let initialReads = 0;
    let allowTransactions!: () => void;
    const bothReadCandidate = new Promise<void>((resolve) => { allowTransactions = resolve; });
    mocks.tradeEpisodeFindFirst.mockImplementation(async () => {
      if (++initialReads === 2) allowTransactions();
      await bothReadCandidate;
      return { id: trade.id };
    });
    let serial = Promise.resolve();
    mocks.transaction.mockImplementation((cb) => {
      const transaction = serial.then(() => cb(prisma));
      serial = transaction.then(() => undefined);
      return transaction;
    });
    let locked = false;
    mocks.queryRawUnsafe.mockImplementation(async () => { locked = true; return [{ id: trade.id }]; });
    mocks.tradeEpisodeFindUnique.mockImplementation(async () => {
      expect(locked).toBe(true);
      return structuredClone(trade);
    });
    mocks.tradeOrderLegUpsert.mockImplementation(async (args) => {
      trade.orderLegs = [{ role: "EMERGENCY_EXIT", orderId: args.create.orderId, order: { status: "PENDING_NEW" } }];
      locked = false;
      return { id: "exit-leg-1" };
    });
    const first = { ...input, signal: { ...input.signal, direction: "out" as const } };
    const second = { ...first, signal: { ...first.signal, time: first.signal.time + 300 } };
    const results = await Promise.all([executeAutonomousPaperExitFromChartSignal(first), executeAutonomousPaperExitFromChartSignal(second)]);
    expect(initialReads).toBe(2);
    expect(results).toEqual([
      { outcome: "EXIT_CREATED", tradeId: "trade-1", exitOrderId: "entry-order-1", reasonCodes: [] },
      { outcome: "EXIT_CREATED", tradeId: "trade-1", exitOrderId: "entry-order-1", reasonCodes: ["EXIT_ALREADY_PENDING"] },
    ]);
    expect(mocks.queryRawUnsafe).toHaveBeenCalledTimes(2);
    expect(mocks.queryRawUnsafe).toHaveBeenCalledWith('SELECT "id" FROM "trade_episodes" WHERE "id" = $1 FOR UPDATE', "trade-1");
    expect(mocks.orderUpsert).toHaveBeenCalledOnce();
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({ where: { clientOrderId: `chart-exit:trade-1:${first.signal.id}:${first.signal.time}` } }));
    expect(mocks.tradeOrderLegUpsert).toHaveBeenCalledOnce();
    expect(trade.orderLegs[0].orderId).toBe("entry-order-1");
    expect(mocks.journalOrderEvent).toHaveBeenCalledOnce();
  });

  it.each(["closed trade", "flat position", "changed quantity"])("rechecks %s under the exit lock", async (condition) => {
    if (condition === "closed trade") mocks.tradeEpisodeFindUnique.mockResolvedValueOnce({ id: "trade-1", accountId: "account-1", symbol: "SHOP.TO", status: "CLOSED", orderLegs: [] });
    mocks.positionFindUnique.mockResolvedValueOnce({ quantity: new Decimal(condition === "flat position" ? "0" : "7") });
    const input = chartEntryInput();
    const result = await executeAutonomousPaperExitFromChartSignal({ ...input, signal: { ...input.signal, direction: "out" } });
    expect(mocks.queryRawUnsafe).toHaveBeenCalledOnce();
    if (condition === "changed quantity") {
      expect(result.outcome).toBe("EXIT_CREATED");
      expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ qty: "7.00000000", reservedQty: new Decimal("7") }) }));
    } else {
      expect(result).toEqual({ outcome: "BLOCKED", reasonCodes: ["NO_OPEN_POSITION_FOR_EXIT"] });
      expect(mocks.orderUpsert).not.toHaveBeenCalled();
      expect(mocks.tradeOrderLegUpsert).not.toHaveBeenCalled();
    }
  });

  it("rejects an exit for an account owned by another user", async () => {
    mocks.accountFindUnique.mockResolvedValueOnce({ userId: "another-user", mode: "SANDBOX" });
    const input = chartEntryInput();
    expect(await executeAutonomousPaperExitFromChartSignal({ userId: input.userId, accountId: input.accountId, symbol: input.symbol, signal: { ...input.signal, direction: "out" }, asOf })).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["ACCOUNT_UNSUPPORTED_OR_MISSING"] });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("persists the authoritative v2 bracket and classified plan metadata", async () => {
    const input = chartEntryInput();
    const profile = DEFAULT_TRADING_PROFILE_V2;
    mocks.tradingProfileVersionFindUnique.mockResolvedValue({ id: profile.profileVersionId, profileId: profile.profileId });
    const prices = { entryPrice: 12.6, stopPrice: 12.3, targetPrice: 13.2 };
    const regime = { contractVersion: STRATEGY_CONTRACT_VERSION, proxySymbol: "XIU.TO", regime: "SUPPORTIVE", score: 5, asOf: asOf.toISOString() } as const;
    const result = await executeAutonomousPaperEntryFromChartSignal({
      ...input, tradingProfile: profile, prices,
      planMetadata: { regime, gapBand: "ELEVATED", exitModel: "FIXED_2R" },
    });
    expect(result?.outcome).toBe("ENTRY_CREATED");
    expect(mocks.setupSignalRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      strategyVersionId: "TSX_SHORT_DURATION_MOMENTUM.v2", triggerPrice: 12.6, invalidationPrice: 12.3, targetPrice: 13.2,
    }) }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      inputSnapshot: expect.objectContaining({
        proposedTrade: expect.objectContaining({ entryPrice: "12.6000", stopPrice: "12.3000", targetPrice: "13.2000" }),
        profile: expect.objectContaining({ schemaVersion: "trading-profile.v2" }),
      }),
    }) }));
    expect(mocks.tradePlanRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      strategyVersionId: "TSX_SHORT_DURATION_MOMENTUM.v2", exitModel: "FIXED_2R", gapBand: "ELEVATED",
      regimeSnapshot: regime, barStateConfig: profile.observation.barStateMachine,
      triggerLevel: "12.6000", invalidationLevel: "12.3000", entryExpiryAt: expect.any(Date),
      entryOrder: expect.objectContaining({ limitPrice: "12.6000" }),
      protectiveStop: expect.objectContaining({ stopPrice: "12.3000" }),
      targetOrder: expect.objectContaining({ limitPrice: "13.2000" }),
    }) }));
  });

  it("preserves the 2.25R gate for a fixed-2R bracket and releases the reservation", async () => {
    const profile = { ...DEFAULT_TRADING_PROFILE_V2, quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minRewardRisk: 2.25 } };
    mocks.tradingProfileVersionFindUnique.mockResolvedValue({ id: profile.profileVersionId, profileId: profile.profileId });
    const result = await executeAutonomousPaperEntryFromChartSignal({
      ...chartEntryInput(), tradingProfile: profile, prices: { entryPrice: 12.6, stopPrice: 12.3, targetPrice: 13.2 },
    });
    expect(result).toMatchObject({ outcome: "PLANNING_REJECTED", reasonCodes: ["PLAN_REWARD_RISK_BELOW_MINIMUM"] });
    expect(mocks.releaseRiskReservation).toHaveBeenCalledOnce();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("releases reserved risk and cash before journaling a planning rejection", async () => {
    const journalFailure = new Error("rejection audit unavailable");
    mocks.journalTradeRejected.mockRejectedValueOnce(journalFailure);
    await expect(createAutonomousPaperEntry({
      enabled: true, accountId: "account-1", sessionId: "session-1", strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(), planning: { ...planningInput, market: { currentPrice: "14.0000" } }, asOf,
    })).rejects.toThrow(journalFailure);
    expect(mocks.releaseRiskReservation).toHaveBeenCalledWith(expect.objectContaining({
      reservationId: "reservation-1", accountId: "account-1", sessionId: "session-1", reason: "PLANNING_REJECTED", now: asOf,
      riskAmount: expect.any(String), cashAmount: expect.any(String),
    }));
    expect(mocks.releaseRiskReservation).toHaveBeenCalledOnce();
    expect(mocks.releaseRiskReservation.mock.invocationCallOrder[0]).toBeLessThan(mocks.journalTradeRejected.mock.invocationCallOrder[0]);
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it.each(["journalTradePlanned", "journalOrderEvent"] as const)("contains %s failure after creating an order", async (event) => {
    mocks[event].mockRejectedValueOnce(new Error("audit down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await createAutonomousPaperEntry({
        enabled: true, accountId: "account-1", sessionId: "session-1", strategyVersionId: "rules-mvp-1",
        risk: baseRiskInput(), planning: planningInput, asOf,
      });
      expect(result.outcome).toBe("ENTRY_CREATED");
      expect(mocks.orderUpsert).toHaveBeenCalledOnce();
      expect(mocks.journalTradePlanned).toHaveBeenCalledOnce();
      expect(mocks.journalOrderEvent).toHaveBeenCalledOnce();
      expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith("[AutonomousPaperEngine] Entry audit persistence failed after order creation", expect.objectContaining({ error: "audit down", entryOrderId: "entry-order-1" }));
    } finally { log.mockRestore(); }
  });

  it("rejects a missing v2 snapshot instead of replacing the policy after quality", async () => {
    mocks.tradingProfileVersionFindUnique.mockResolvedValueOnce(null);
    await expect(executeAutonomousPaperEntryFromChartSignal({
      ...chartEntryInput(), tradingProfile: DEFAULT_TRADING_PROFILE_V2,
      prices: { entryPrice: 12.6, stopPrice: 12.3, targetPrice: 13.2 },
    })).rejects.toThrow("V2_PROFILE_SNAPSHOT_STALE");
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(mocks.setupSignalRecordUpsert).not.toHaveBeenCalled();
  });

  it("rejects a persisted profile owned by a different user/account", async () => {
    mocks.tradingProfileFindFirst.mockResolvedValueOnce(null);
    await expect(executeAutonomousPaperEntryFromChartSignal(chartEntryInput())).rejects.toThrow("PROFILE_ACCOUNT_MISMATCH");
    expect(mocks.tradingProfileFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: DEFAULT_TRADING_PROFILE.profileId, userId: "user-1", accountId: "account-1" } }));
    expect(mocks.setupSignalRecordUpsert).not.toHaveBeenCalled();
  });

  it.each([{ userId: "another-user", mode: "SANDBOX" }, { userId: "user-1", mode: "LIVE" }])("blocks an unauthorized/non-paper account %j", async (account) => {
    mocks.accountFindUnique.mockResolvedValueOnce({ id: "account-1", currency: "CAD", ...account });
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await executeAutonomousPaperEntryFromChartSignal(chartEntryInput())).toMatchObject({ outcome: "BLOCKED" });
      expect(log).toHaveBeenCalledOnce();
      expect(mocks.setupSignalRecordUpsert).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("derives v2 prices from structure, rounds once, and respects explicit resistance", () => {
    const input = chartEntryInput();
    const bars = Array.from({ length: 30 }, (_, i) => ({ ...input.bars[0], time: asOf.getTime() / 1000 - (30 - i) * 300, open: 12.5, high: 12.8, low: 12.4 }));
    const args = { signal: input.signal, quote: input.quote, bars, profile: DEFAULT_TRADING_PROFILE_V2 };
    expect(deriveChartSignalPrices(args)).toEqual({ entryPrice: 12.6, stopPrice: 12.3, targetPrice: 13.2 });
    expect(deriveChartSignalPrices({ ...args, quote: { ...input.quote, price: 12.603 }, signal: { ...input.signal, evidence: { support: 12.304 } } })).toEqual({ entryPrice: 12.61, stopPrice: 12.3, targetPrice: 13.23 });
    expect(deriveChartSignalPrices({ ...args, bars: [] })).toBeNull();
    expect(deriveChartSignalPrices({ ...args, signal: { ...input.signal, evidence: {} } })).toBeNull();
    expect(deriveChartSignalPrices({ ...args, signal: { ...input.signal, evidence: { support: 12.3, resistance: 13 } } })).toEqual({ entryPrice: 12.6, stopPrice: 12.3, targetPrice: 13 });
    // Do not manufacture 2.25R to make an incompatible fixed-2R profile pass.
    expect(deriveChartSignalPrices({ ...args, profile: { ...DEFAULT_TRADING_PROFILE_V2, quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minRewardRisk: 2.25 } } })?.targetPrice).toBe(13.2);
  });

  it("stays disabled unless explicitly enabled", async () => {
    const result = await createAutonomousPaperEntry({
      enabled: false,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    expect(result).toEqual({ outcome: "DISABLED" });
    expect(mocks.riskDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("creates one approved risk decision, reservation, plan, and paper entry from a finalized triggered setup", async () => {
    const result = await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    expect(result).toMatchObject({
      outcome: "ENTRY_CREATED",
      riskDecisionRecordId: "risk-decision-record-1",
      reservationId: "reservation-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      entryOrderId: "entry-order-1",
    });
    expect(mocks.reserveRiskForApprovedDecision).toHaveBeenCalledTimes(1);
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ inputSnapshot: baseRiskInput() }),
    }));
    expect(mocks.tradePlanRecordUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.orderUpsert.mock.calls[0][0]).toMatchObject({
      where: { clientOrderId: "plan:signal-1:quality-1:risk-policy.v1:862:12.6000:12.3100:13.2000:entry" },
      create: {
        accountId: "account-1",
        symbol: "SHOP.TO",
        side: "BUY",
        orderType: "LIMIT",
        timeInForce: "DAY",
        limitPrice: "12.6000",
        status: "PENDING_NEW",
      },
    });
    expect(mocks.tradeEpisodeUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ planId: "plan-record-1", observationDeadline: new Date("2026-09-08T14:20:00.000Z") }) }));
    expect(mocks.tradeOrderLegUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ role: "ENTRY", orderId: "entry-order-1" }) }));
    expect(mocks.tradeOrderLegUpsert).toHaveBeenCalledTimes(4);
    expect(mocks.journalSignalTriggered).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      signalId: "signal-1",
      symbol: "SHOP.TO",
      score: { total: 82 },
    }));
    expect(mocks.journalTradePlanned).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      riskDecisionId: "risk-decision-record-1",
    }));
    expect(mocks.journalOrderEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      eventType: "ORDER_SUBMITTED",
      orderId: "entry-order-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
    }));
  });

  it("uses stable idempotency keys across duplicate entry attempts", async () => {
    await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });
    mocks.reserveRiskForApprovedDecision.mockResolvedValueOnce({
      outcome: "RESERVED",
      reservation: { id: "reservation-1" },
      created: false,
    });
    await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    const clientOrderIds = mocks.orderUpsert.mock.calls.map((call) => call[0].where.clientOrderId);
    expect(new Set(clientOrderIds).size).toBe(1);
    expect(mocks.reserveRiskForApprovedDecision).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: "risk-reservation:risk-decision-record-1",
    }));
  });

  it("attaches only the protective stop after an entry fill and records the observation deadline", async () => {
    mocks.orderUpsert.mockResolvedValueOnce({ id: "stop-order-1" });

    const result = await attachProtectionForEntryFill({
      accountId: "account-1",
      userId: "user-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      entryFilledQty: "40",
      currentProtectiveQty: "0",
      currentTargetQty: "0",
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: "862",
        stopPrice: "12.3100",
        idempotencyKey: "plan-1:protective-stop",
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: "862",
        limitPrice: "13.2000",
        idempotencyKey: "plan-1:target",
      },
      observationDeadline: new Date("2026-09-08T14:15:00.000Z"),
    });

    expect(result).toEqual({
      protectiveStopOrderId: "stop-order-1",
      targetOrderId: null,
      unprotectedQty: "40.00000000",
    });
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.orderUpsert.mock.calls[0][0]).toMatchObject({
      where: { clientOrderId: "plan-1:protective-stop" },
      create: { side: "SELL", orderType: "STOP", qty: "40.00000000", reservedQty: new Decimal("40") },
    });
    expect(mocks.tradeOrderLegUpsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ orderId: "stop-order-1", intendedQty: new Decimal("40") }) }));
    expect(mocks.tradeEpisodeUpdate).toHaveBeenCalledWith({ where: { id: "trade-1" }, data: { observationDeadline: new Date("2026-09-08T14:15:00.000Z") } });
    expect(mocks.journalOrderEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      eventType: "ORDER_SUBMITTED",
      orderId: "stop-order-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
    }));
    expect(mocks.journalOrderEvent).toHaveBeenCalledTimes(1);
  });

  it("resizes the protective stop cumulatively using a stable client ID", async () => {
    mocks.orderUpsert.mockResolvedValueOnce({ id: "stop-order-1" });

    await attachProtectionForEntryFill({
      accountId: "account-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      entryFilledQty: "10",
      currentProtectiveQty: "5",
      currentTargetQty: "5",
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: "10",
        stopPrice: "12.3100",
        idempotencyKey: "plan-1:protective-stop",
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: "10",
        limitPrice: "13.2000",
        idempotencyKey: "plan-1:target",
      },
    });

    expect(mocks.orderUpsert.mock.calls[0][0]).toMatchObject({
      where: { clientOrderId: "plan-1:protective-stop" },
      create: { qty: "10.00000000", reservedQty: new Decimal("10") },
      update: { qty: "10.00000000", reservedQty: new Decimal("10") },
    });
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
  });

  it("logs STOP_PROTECTION_INTERRUPTED when a previously-canceled protective stop is detected", async () => {
    mocks.orderUpsert.mockResolvedValueOnce({ id: "stop-order-replacement" });
    mocks.tradeOrderLegFindFirst.mockResolvedValueOnce({
      id: "leg-stop",
      order: { id: "stop-order-stale", status: "CANCELED" },
      intendedQty: new Decimal("40"),
    });

    const result = await attachProtectionForEntryFill({
      accountId: "account-1",
      userId: "user-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      entryFilledQty: "40",
      currentProtectiveQty: "0",
      currentTargetQty: "0",
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: "40",
        stopPrice: "12.3100",
        idempotencyKey: "plan-1:protective-stop",
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: "40",
        limitPrice: "13.2000",
        idempotencyKey: "plan-1:target",
      },
    });

    expect(mocks.journalProtectionInterrupted).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      interruptedStopOrderId: "stop-order-stale",
      detectedStopQty: "40",
      entryFilledQty: "40",
    }));
    expect(result.protectiveStopOrderId).toBe("stop-order-replacement");
  });

  it("closes a trade through OCO and releases risk exactly once across duplicate exit events", async () => {
    mocks.applyOcoExitFill
      .mockResolvedValueOnce({ closed: true, canceledSiblingOrderIds: ["target-order-1"] })
      .mockResolvedValueOnce({ closed: false, canceledSiblingOrderIds: [] });
    mocks.releaseRiskReservation.mockResolvedValueOnce(true);

    const first = await closeAutonomousPaperTrade({
      tradeId: "trade-1",
      filledExitOrderId: "stop-order-1",
      exitReason: "stop",
      reservationId: "reservation-1",
      accountId: "account-1",
      userId: "user-1",
      sessionId: "session-1",
      planId: "plan-record-1",
      symbol: "SHOP.TO",
      riskAmount: "249.9800",
      cashAmount: "10861.2000",
      positionQty: "40",
      exitQty: "40",
      completedJournal: {
        fills: [{ id: "entry-fill-1" }, { id: "exit-fill-1" }],
        metrics: {
          plannedRiskAmount: "249.9800",
          actualPnl: "80.0000",
          rMultiple: "0.3200",
          plannedVsActualEntrySlippage: "0.0000",
          plannedVsActualExitDelta: "0.0000",
          mae: null,
          mfe: "90.0000",
          holdTimeSeconds: 1200,
        },
      },
      now: asOf,
    });
    const second = await closeAutonomousPaperTrade({
      tradeId: "trade-1",
      filledExitOrderId: "stop-order-1",
      exitReason: "stop",
      reservationId: "reservation-1",
      accountId: "account-1",
      sessionId: "session-1",
      riskAmount: "249.9800",
      cashAmount: "10861.2000",
      positionQty: "40",
      exitQty: "40",
      now: asOf,
    });

    expect(first).toEqual({ closed: true, riskReleased: true, cappedExitQty: "40.00000000", canceledSiblingOrderIds: ["target-order-1"] });
    expect(second).toEqual({ closed: false, riskReleased: false, cappedExitQty: "40.00000000", canceledSiblingOrderIds: [] });
    expect(mocks.releaseRiskReservation).toHaveBeenCalledTimes(1);
    expect(mocks.journalTradeCompleted).toHaveBeenCalledTimes(1);
    expect(mocks.journalTradeCompleted).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      tradeId: "trade-1",
      planId: "plan-record-1",
      symbol: "SHOP.TO",
      exitReason: "stop",
    }));
    expect(mocks.journalRiskReleased).toHaveBeenCalledTimes(1);
    expect(mocks.journalRiskReleased).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      reservationId: "reservation-1",
      reason: "trade-stop",
    }));
  });

  it("blocks new entries on daily loss risk rejection", async () => {
    const result = await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput({ portfolio: { ...baseRiskInput().portfolio, dayRealizedPnl: "-2500.0000" } }),
      planning: planningInput,
      asOf,
    });

    expect(result.outcome).toBe("RISK_REJECTED");
    if (result.outcome !== "RISK_REJECTED") return;
    expect(result.decision.reasonCodes).toContain("RISK_DAILY_LOSS_LIMIT_EXCEEDED");
    expect(mocks.reserveRiskForApprovedDecision).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("kill switches block entries while exit close/release remains available", async () => {
    mocks.getEngineExecutionPermissions.mockResolvedValueOnce({
      entriesAllowed: false,
      entryCancellationAllowed: true,
      exitProtectionAllowed: true,
      reasonCodes: ["ENGINE_PAUSED"],
    });

    const blocked = await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    expect(blocked).toEqual({ outcome: "BLOCKED", reasonCodes: ["ENGINE_PAUSED"] });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();

    mocks.applyOcoExitFill.mockResolvedValueOnce({ closed: true, canceledSiblingOrderIds: [] });
    mocks.releaseRiskReservation.mockResolvedValueOnce(true);
    const closed = await closeAutonomousPaperTrade({
      tradeId: "trade-1",
      filledExitOrderId: "target-order-1",
      exitReason: "target",
      reservationId: "reservation-1",
      accountId: "account-1",
      sessionId: "session-1",
      riskAmount: "249.9800",
      cashAmount: "10861.2000",
      positionQty: "40",
      exitQty: "40",
      now: asOf,
    });

    expect(closed.closed).toBe(true);
    expect(closed.riskReleased).toBe(true);
    expect(mocks.applyOcoExitFill).toHaveBeenCalledTimes(1);
    expect(mocks.releaseRiskReservation).toHaveBeenCalledTimes(1);
  });

  it("executes autonomous paper entry from a valid chart signal", async () => {
    mocks.strategyVersionUpsert.mockResolvedValueOnce({ id: "strategy-row-1" });
    mocks.riskPolicyVersionUpsert.mockResolvedValueOnce({ id: "risk-policy-row-1" });

    const result = await executeAutonomousPaperEntryFromChartSignal({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "chart-analysis-1",
      signal: {
        id: "momentum_breakout",
        direction: "in",
        time: Math.floor(asOf.getTime() / 1000) - 120,
        barIndex: 10,
        strength: "strong",
        confidence: 85,
        reasons: ["2m momentum breakout"],
        evidence: { close: 12.6, compressedLow: 12.3 },
      },
      quality: {
        passed: true,
        rejectedReasons: [],
        score: 88,
        factors: [{ name: "signal", score: 25, max: 25, reasons: [] }],
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.6,
        previousClose: 12,
        change: 0.6,
        changePercent: 5,
        open: 12,
        high: 12.8,
        low: 11.9,
        volume: 1_000_000,
        currency: "CAD",
        exchange: "TOR",
        exchangeName: "Toronto",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [{ time: Math.floor(asOf.getTime() / 1000) - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
      dailyBars: chartDailyBars(),
      tradingProfile: DEFAULT_TRADING_PROFILE,
      asOf,
      sessionId: "session-1",
    });

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result).toEqual(expect.objectContaining({ outcome: "ENTRY_CREATED", tradeId: "trade-1", entryOrderId: "entry-order-1" }));
    expect(mocks.expireRiskReservations).toHaveBeenCalledWith({ accountId: "account-1", now: asOf });
    expect(mocks.expireRiskReservations.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.riskReservationAggregate.mock.invocationCallOrder[0],
    );
    expect(mocks.setupSignalRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        strategyVersionId: "strategy-row-1",
        setup: "BREAKOUT",
        symbol: "SHOP.TO",
        evidence: expect.objectContaining({ markerId: "momentum_breakout", markerConfidence: 85 }),
      }),
    }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        inputSnapshot: expect.objectContaining({
          candidate: expect.objectContaining({ strategyVersion: "strategy-row-1", score: 88 }),
        }),
      }),
    }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ policyVersionId: "risk-policy-row-1" }),
    }));
    expect(mocks.journalSignalTriggered).toHaveBeenCalledWith(expect.objectContaining({
      strategyVersionId: "strategy-row-1",
    }));
    expect(result.outcome).toBe("ENTRY_CREATED");
    if (result.outcome !== "ENTRY_CREATED") return;
    expect(result.allocationPreview).toMatchObject({
      outcome: "APPROVED",
      buyingPowerRequired: result.riskDecision.buyingPowerRequired,
    });
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ reservedCash: new Decimal("0") }),
            update: expect.objectContaining({ reservedCash: new Decimal("0") }),
    }));
  });

  it("persists reserved-cash availability and quantity-based valuation rather than cached market value", async () => {
    mocks.accountFindUnique.mockResolvedValue({
      id: "account-1", userId: "user-1", mode: "SANDBOX", currency: "CAD",
      cashBalance: new Decimal("95000"), reservedCash: new Decimal("1000"), initialBalance: new Decimal("100000"),
    });
    mocks.positionFindMany.mockResolvedValue([{
      symbol: "BTE.TO", quantity: new Decimal("500"), averageCost: new Decimal("10"), currentPrice: new Decimal("12"), marketValue: new Decimal("1"),
    }]);
    expect(await executeAutonomousPaperEntryFromChartSignal(chartEntryInput())).toMatchObject({ outcome: "ENTRY_CREATED" });
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      inputSnapshot: expect.objectContaining({
        account: expect.objectContaining({ equity: "101000.0000", cashAvailable: "94000.0000" }),
        portfolio: expect.objectContaining({ grossExposureAmount: "6000.0000", sectorExposureAmount: "6000.0000" }),
      }),
    }) }));
  });

  it("does not plan, place, or release capacity when lock-time reevaluation rejects", async () => {
    mocks.reserveRiskForApprovedDecision.mockResolvedValue({ outcome: "REJECTED", reasonCodes: ["RISK_OPEN_RISK_LIMIT_EXCEEDED"] });
    expect(await createAutonomousPaperEntry(checkpointInput())).toMatchObject({ outcome: "BLOCKED", reasonCodes: ["RISK_OPEN_RISK_LIMIT_EXCEEDED"] });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
    expect(mocks.tradePlanRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.releaseRiskReservation).not.toHaveBeenCalled();
    expect(mocks.journalTradeRejected).toHaveBeenCalledWith(expect.objectContaining({ reasonCodes: ["RISK_OPEN_RISK_LIMIT_EXCEEDED"] }));
  });

  it.each([
    ["missing", undefined],
    ["insufficient", chartDailyBars(19)],
    ["low dollar volume", chartDailyBars().map((bar) => ({ ...bar, volume: 400_000 }))],
    ["invalid", chartDailyBars().map((bar, index) => index === 0 ? { ...bar, high: 1 } : bar)],
  ])("rejects %s chart daily history despite passed quality before side effects", async (_label, dailyBars) => {
    const result = await executeAutonomousPaperEntryFromChartSignal({ ...chartEntryInput(), dailyBars });

    expect(result).toBeNull();
    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
  });

  it("uses the chart profile's latest five completed daily bars for risk ADV", async () => {
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    try {
      const input = chartEntryInput();
      const history = chartDailyBars().map((bar, index) => ({ ...bar, volume: index < 15 ? 2_000_000 : 1_000_000 }));
      history.push({ ...history[0], time: asOf.getTime() / 1000, volume: 10_000_000 });
      const result = await executeAutonomousPaperEntryFromChartSignal({
        ...input,
        dailyBars: history,
        tradingProfile: { ...DEFAULT_TRADING_PROFILE, mandate: { ...DEFAULT_TRADING_PROFILE.mandate, requiredDailyBars: 5 } },
      });

      expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
      expect(riskSpy).toHaveBeenCalledWith(expect.objectContaining({ liquidity: { averageDailyVolumeShares: 1_000_000 } }));
    } finally {
      riskSpy.mockRestore();
    }
  });

  it("keeps analysis ADV based on the latest twenty bars despite malformed older history", async () => {
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    try {
      const input = chartEntryInput();
      const history = chartDailyBars().map((bar) => ({ ...bar, volume: 500_000 }));
      const result = await executeAutonomousPaperEntryFromAnalysis({
        userId: input.userId, accountId: input.accountId, symbol: input.symbol, analysisId: "analysis-legacy-adv",
        quote: { ...input.quote, volume: 10_000_000 }, bars: input.bars,
        dailyBars: [{ ...history[0], time: history[0].time - 86_400, high: 1, volume: NaN }, ...history],
        tradingProfile: DEFAULT_TRADING_PROFILE, asOf, enabled: true,
        decisionEvidence: {
          mandate: { passed: true, reasons: [], evidence: {} },
          dataQuality: { passed: true, reasons: [], evidence: {} },
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: ["Breakout above range"], evidence: { atr14: 0.3, close: 12.6 } }],
          quality: { passed: true, rejectedReasons: [], scoreCard: { total: 85, max: 100, factors: [] } },
        },
      });

      expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
      expect(riskSpy).toHaveBeenCalledWith(expect.objectContaining({ liquidity: { averageDailyVolumeShares: 500_000 } }));
    } finally {
      riskSpy.mockRestore();
    }
  });

  it("replaces a stale chart-signal profile snapshot before persisting decision records", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.tradingProfileVersionFindUnique.mockResolvedValueOnce(null);
    mocks.strategyVersionUpsert.mockResolvedValueOnce({ id: "strategy-row-1" });
    mocks.riskPolicyVersionUpsert.mockResolvedValueOnce({ id: "risk-policy-row-1" });

    const result = await executeAutonomousPaperEntryFromChartSignal({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "chart-analysis-stale-profile",
      signal: {
        id: "momentum_breakout",
        direction: "in",
        time: Math.floor(asOf.getTime() / 1000) - 120,
        barIndex: 10,
        strength: "strong",
        confidence: 85,
        reasons: ["2m momentum breakout"],
        evidence: { close: 12.6, compressedLow: 12.3 },
      },
      quality: {
        passed: true,
        rejectedReasons: [],
        score: 88,
        factors: [{ name: "signal", score: 25, max: 25, reasons: [] }],
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.6,
        previousClose: 12,
        change: 0.6,
        changePercent: 5,
        open: 12,
        high: 12.8,
        low: 11.9,
        volume: 1_000_000,
        currency: "CAD",
        exchange: "TOR",
        exchangeName: "Toronto",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [{ time: Math.floor(asOf.getTime() / 1000) - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
      dailyBars: chartDailyBars(),
      tradingProfile: {
        ...DEFAULT_TRADING_PROFILE,
        profileId: "stale-profile",
        profileVersionId: "missing-version",
      },
      asOf,
      sessionId: "session-1",
    });

    expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
    expect(mocks.getOrCreateActiveTradingProfile).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "account-1",
      actorId: "user-1",
    });
    expect(mocks.riskPolicyVersionUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ profileVersionId: "profile-version-1" }),
      update: expect.objectContaining({ profileVersionId: "profile-version-1" }),
    }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ profileVersionId: "profile-version-1" }),
    }));
    expect(warnSpy).toHaveBeenCalledWith("[AutonomousPaperEngine] Replaced stale trading profile snapshot with active persisted profile", expect.objectContaining({
      staleProfileVersionId: "missing-version",
      activeProfileVersionId: "profile-version-1",
    }));
  });

  it("does not execute chart signal entries when quality fails, direction is out, or strength is watch", async () => {
    const base = {
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "chart-analysis-1",
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.6,
        previousClose: 12,
        change: 0.6,
        changePercent: 5,
        open: 12,
        high: 12.8,
        low: 11.9,
        volume: 1_000_000,
        currency: "CAD" as const,
        exchange: "TOR",
        exchangeName: "Toronto",
        marketState: "REGULAR" as const,
        updatedAt: asOf.toISOString(),
      },
      bars: [{ time: Math.floor(asOf.getTime() / 1000) - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
      tradingProfile: DEFAULT_TRADING_PROFILE,
      asOf,
    };

    const failedQuality = await executeAutonomousPaperEntryFromChartSignal({
      ...base,
      signal: { id: "momentum_breakout", direction: "in", time: Math.floor(asOf.getTime() / 1000), barIndex: 1, strength: "strong", confidence: 85, reasons: [], evidence: {} },
      quality: { passed: false, rejectedReasons: ["SIGNAL_BELOW_THRESHOLD"], score: 0, factors: [] },
    });
    const outSignal = await executeAutonomousPaperEntryFromChartSignal({
      ...base,
      signal: { id: "candle_pattern_exit", direction: "out", time: Math.floor(asOf.getTime() / 1000), barIndex: 1, strength: "strong", confidence: 85, reasons: [], evidence: {} },
      quality: { passed: true, rejectedReasons: [], score: 80, factors: [] },
    });
    const watchSignal = await executeAutonomousPaperEntryFromChartSignal({
      ...base,
      signal: { id: "momentum_breakout", direction: "in", time: Math.floor(asOf.getTime() / 1000), barIndex: 1, strength: "watch", confidence: 85, reasons: [], evidence: {} },
      quality: { passed: true, rejectedReasons: [], score: 80, factors: [] },
    });

    expect(failedQuality).toBeNull();
    expect(outSignal).toBeNull();
    expect(watchSignal).toBeNull();
    expect(mocks.riskDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("executes autonomous paper entry from analysis when setup is triggered", async () => {
    const result = await executeAutonomousPaperEntryFromAnalysis({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "analysis-1",
      decisionEvidence: {
        mandate: { passed: true, reasons: [], evidence: {} },
        dataQuality: { passed: true, reasons: [], evidence: {} },
        scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
        setupSignals: [
          {
            setup: "breakout",
            state: "triggered",
            reasons: ["Breakout above range"],
            evidence: { atr14: 0.3, close: 12.6 },
          },
        ],
        quality: {
          passed: true,
          rejectedReasons: [],
          scoreCard: { total: 85, max: 100, factors: [] },
        },
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.59,
        previousClose: 12.0,
        change: 0.59,
        changePercent: 4.9,
        open: 12.0,
        high: 12.7,
        low: 11.9,
        volume: 2_000_000,
        currency: "CAD",
        exchange: "TSX",
        exchangeName: "Toronto Stock Exchange",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [
        {
          time: Math.floor(asOf.getTime() / 1000),
          open: 12.5,
          high: 12.7,
          low: 12.4,
          close: 12.6,
          volume: 300_000,
        },
      ],
      tradingProfile: DEFAULT_TRADING_PROFILE,
      asOf,
      enabled: true,
    });

    expect(result).toEqual(
      expect.objectContaining({
        outcome: "ENTRY_CREATED",
        tradeId: "trade-1",
        entryOrderId: "entry-order-1",
      }),
    );
  });

  it("executes an early-entry override from analysis with reduced risk", async () => {
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      quality: {
        ...DEFAULT_TRADING_PROFILE.quality,
        minScore: 65,
        earlyEntry: {
          enabled: true,
          maxScoreShortfall: 3,
          allowedSetups: ["vwap_reclaim" as const],
          requireAnyScannerPassed: false,
          riskMultiplier: 0.5,
        },
      },
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        riskPerTradePct: 1,
      },
    };

    const result = await executeAutonomousPaperEntryFromAnalysis({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "analysis-early-1",
      decisionEvidence: {
        mandate: { passed: true, reasons: [], evidence: {} },
        dataQuality: { passed: true, reasons: [], evidence: {} },
        scannerHits: [{ scanner: "momentum", passed: false, reasons: [], evidence: {} }],
        setupSignals: [
          {
            setup: "vwap_reclaim",
            state: "triggered",
            reasons: ["Price reclaimed VWAP from below"],
            evidence: { atr14: 0.3, close: 12.6 },
          },
        ],
        quality: {
          passed: false,
          rejectedReasons: [
            "No scanner passed",
            "Score is below the configured passing threshold",
            "No planner context was provided for reward/risk hard-gate validation",
          ],
          scoreCard: { total: 63, max: 100, factors: [] },
        },
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.59,
        previousClose: 12.0,
        change: 0.59,
        changePercent: 4.9,
        open: 12.0,
        high: 12.7,
        low: 11.9,
        volume: 2_000_000,
        currency: "CAD",
        exchange: "TSX",
        exchangeName: "Toronto Stock Exchange",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [
        {
          time: Math.floor(asOf.getTime() / 1000),
          open: 12.5,
          high: 12.7,
          low: 12.4,
          close: 12.6,
          volume: 300_000,
        },
      ],
      tradingProfile: profile,
      asOf,
      enabled: true,
    });

    expect(result).toEqual(expect.objectContaining({ outcome: "ENTRY_CREATED" }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        approvedQty: "1666",
        riskAmount: "499.8000",
        inputSnapshot: expect.objectContaining({
          profile: expect.objectContaining({
            risk: expect.objectContaining({ riskPerTradePct: 0.5 }),
          }),
        }),
      }),
    }));
  });
});
