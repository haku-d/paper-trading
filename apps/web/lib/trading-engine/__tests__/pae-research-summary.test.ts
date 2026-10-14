import { describe, expect, it } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import type { PaeEntryPlan, PaeEntryResult } from "../pae-entry-contracts";
import type { PaeExecutionFill, PaeExecutionResult } from "../pae-execution-contracts";
import type { PaeResearchSessionResult } from "../pae-research-contracts";
import { summarizePaeResearch } from "../pae-research-summary";

function session(overrides: Partial<PaeResearchSessionResult> = {}): PaeResearchSessionResult {
  return {
    session: { symbol: "ABC", sessionDate: "2026-01-05", openTime: 0, closeTime: 23400, openingPrice: 10 },
    asOf: 23400,
    audit: { expectedBarCount: 78, observedBarCount: 78, missingEndTimes: [], issues: [], completeThroughAsOf: true, fullSessionObserved: true },
    baseDetection: { specVersion: "pae-v1.2", mode: "IMMEDIATE", symbol: "ABC", sessionDate: "2026-01-05", status: "NO_PRESSURE", pressure: null, base: null, candidates: [], cancellation: null },
    signal: { variant: "PAE-R", status: "NO_SIGNAL", signal: null, evaluations: [], termination: null },
    stage: "NO_SIGNAL", reason: null, entry: null, execution: null,
    ...overrides,
  };
}

function plan(): PaeEntryPlan {
  return {
    researchOnly: true, executionAuthorized: false, attemptKey: "ABC:2026-01-05", configSha256: "config", feeScheduleId: "fees", tickRuleId: "tick",
    quoteIndex: 0, decisionTime: 100, entryDeadline: 200, holdingDeadline: 1000, quantity: 10,
    entryLimit: "10", stop: "9", target: "12", stopSlippageAllowance: "0", buyFee: "0", targetSellFee: "0", stopSellFee: "0",
    plannedReward: "20", plannedLoss: "10", netRewardRisk: "2", cashReservation: "100", grossNotional: "100", sizingIterations: 1,
  };
}

function admission(overrides: Partial<PaeEntryResult> = {}): PaeEntryResult {
  return { status: "PLANNED", reason: null, quoteIndex: 0, plan: plan(), quoteRejections: [], ...overrides };
}

function fill(side: "BUY" | "SELL", time: number): PaeExecutionFill {
  return { orderId: side, side, time, quantity: 10, price: "10", reason: side === "BUY" ? "ENTRY" : "TIME", notional: "100", feeDelta: "0", cashAfter: side === "BUY" ? "900" : "1000", positionAfter: side === "BUY" ? 10 : 0 };
}

function execution(overrides: Partial<PaeExecutionResult> = {}): PaeExecutionResult {
  return {
    researchOnly: true, executionAuthorized: false, promotionEligible: false,
    status: "CLOSED", reason: null, entryResult: admission(), plan: plan(), modelSha256: "model", attemptConsumed: true,
    cancelledEntryQuantity: 0, protectionActive: false, fills: [fill("BUY", 100), fill("SELL", 160)], events: [], quoteRejections: [], breaches: [],
    ledger: { initialCash: "1000", cash: "1000", cashReserved: "0", availableCash: "1000", positionQuantity: 0, entryQuantity: 10,
      entryNotional: "100", saleNotional: "100", feesPaid: "0", realizedPnl: "0", unrealizedPnl: "0", markedTradeEquity: "1000", netTradePnl: "0",
      frozenRisk: "10", reservedRisk: "10", realizedR: "0", markTime: null, markStale: false, orders: [] },
    portfolioDelta: null,
    ...overrides,
  };
}

function trade(pnl: string, overrides: Partial<PaeResearchSessionResult> = {}): PaeResearchSessionResult {
  const result = execution();
  return session({ stage: "EXECUTION", entry: admission(), execution: { ...result, ledger: { ...result.ledger!, realizedPnl: pnl } }, ...overrides });
}

function withLedger(overrides: Partial<NonNullable<PaeExecutionResult["ledger"]>>, executionOverrides: Partial<PaeExecutionResult> = {}): PaeExecutionResult {
  const result = execution();
  return { ...result, ...executionOverrides, ledger: { ...result.ledger!, ...overrides } };
}

describe("summarizePaeResearch", () => {
  it("returns explicit empty statistics without synthetic portfolio metrics", () => {
    expect(summarizePaeResearch([])).toEqual({
      sessions: 0, pressureEvents: 0, qualifiedBases: 0, selectedSignals: 0, plannedEntries: 0,
      executedTrades: 0, completedTrades: 0, unresolvedTrades: 0, unfilledEntries: 0, partialEntries: 0,
      dataLimitedSessions: 0, breachedTrades: 0, completedSessionCount: 0, wins: 0, losses: 0, breakevens: 0,
      completedNetPnl: "0", completedFees: "0", winRate: null, meanWin: null, meanLoss: null,
      netExpectancyCad: null, profitFactor: null, profitFactorStatus: "NO_TRADES",
      completedRTrades: 0, missingRiskDenominators: 0, netExpectancyR: null, meanHoldingSeconds: null,
      maxLosingStreak: 0, rejections: {}, bySymbol: [],
    });
  });

  it("counts observed pressure, frozen bases, selected signals and admissions independently", () => {
    const first = session();
    first.baseDetection.pressure = { barEndTime: 300, decisionTime: 301, runningHigh: 10, close: 9, drawdown: 0.1 };
    const second = session();
    second.baseDetection.base = { startTime: 300, endTime: 1800, decisionTime: 1801, high: 10, low: 9, width: 1 };
    const third = session({ entry: admission() });
    third.signal = { ...third.signal, status: "SIGNAL_SELECTED", signal: { barEndTime: 2100, decisionTime: 2101, close: 10, volume: 100, entryCeiling: 10, volumeBaseline: null } };
    expect(summarizePaeResearch([first, second, third, session({ entry: admission({ status: "REJECTED", plan: null }) })])).toMatchObject({
      sessions: 4, pressureEvents: 1, qualifiedBases: 1, selectedSignals: 1, plannedEntries: 1,
      executedTrades: 0, completedTrades: 0, unfilledEntries: 0, profitFactorStatus: "NO_TRADES",
    });
  });

  it("uses filled quantities and flat positions, retaining closed DATA_ERROR losses and fees", () => {
    const result = summarizePaeResearch([
      trade("999", { execution: withLedger({ realizedPnl: "-12.5", feesPaid: "2.5", realizedR: "-1.25" }, { status: "DATA_ERROR", breaches: ["STOP", "PROTECTION"] }) }),
      trade("999", { execution: withLedger({ entryQuantity: 4, realizedPnl: "5", feesPaid: "1", realizedR: "0.5" }, { cancelledEntryQuantity: 6 }) }),
      trade("999", { execution: withLedger({ positionQuantity: 2, realizedPnl: "200", feesPaid: "50", netTradePnl: "9999", realizedR: "20" }, { status: "DATA_ERROR", breaches: ["STOP"] }) }),
      session({ execution: withLedger({ entryQuantity: 0 }, { status: "UNFILLED", fills: [], cancelledEntryQuantity: 10 }) }),
      session({ execution: execution({ ledger: null, status: "WAITING_FOR_ENTRY", fills: [] }) }),
    ]);
    expect(result).toMatchObject({ executedTrades: 3, completedTrades: 2, unresolvedTrades: 1, partialEntries: 1, unfilledEntries: 1,
      dataLimitedSessions: 2, breachedTrades: 2, completedSessionCount: 1, wins: 1, losses: 1,
      completedNetPnl: "-7.5", completedFees: "3.5", winRate: "0.5", meanWin: "5", meanLoss: "-12.5",
      netExpectancyCad: "-3.75", profitFactor: "0.4", profitFactorStatus: "DEFINED", netExpectancyR: "-0.375" });
  });

  it.each(["MARKET_DATA_MISSING", "ADMISSION_DATA_ERROR"] as const)("counts %s as data limited", (stage) => {
    expect(summarizePaeResearch([session({ stage })]).dataLimitedSessions).toBe(1);
  });

  it.each(["DATA_ERROR", "INVALID_INPUT"] as const)("counts execution %s even without a ledger", (status) => {
    expect(summarizePaeResearch([session({ execution: execution({ status, ledger: null }) })]).dataLimitedSessions).toBe(1);
  });

  it("counts an audited issue once even when other data limitations also apply", () => {
    const input = session({ stage: "MARKET_DATA_MISSING", execution: execution({ status: "DATA_ERROR" }) });
    input.audit.issues = [{ code: "MISSING_BAR", barIndex: null, endTime: 300 }];
    expect(summarizePaeResearch([input]).dataLimitedSessions).toBe(1);
    expect(summarizePaeResearch([session({ audit: input.audit })]).dataLimitedSessions).toBe(1);
  });

  it("does not infer data errors from an unfinished audit or count unexecuted ledgers as trades", () => {
    const input = session({ execution: withLedger({ entryQuantity: 0, realizedPnl: "999", feesPaid: "99" }, { status: "OPEN", fills: [] }) });
    input.audit.completeThroughAsOf = false;
    input.audit.fullSessionObserved = false;
    expect(summarizePaeResearch([input])).toMatchObject({ dataLimitedSessions: 0, executedTrades: 0, completedNetPnl: "0", completedFees: "0" });
  });

  it("keeps sub-cent signs and sums exact beyond native number and default Decimal precision", () => {
    const precision = Decimal.precision;
    const result = summarizePaeResearch([
      trade("100000000000000000000000000.000000000001", { execution: withLedger({ realizedPnl: "100000000000000000000000000.000000000001", feesPaid: "0.000000000001" }) }),
      trade("-100000000000000000000000000"),
      trade("-0.000000000002", { execution: withLedger({ realizedPnl: "-0.000000000002", feesPaid: "0.000000000002" }) }),
      trade("0"),
    ]);
    expect(result).toMatchObject({ completedNetPnl: "-0.000000000001", completedFees: "0.000000000003", wins: 1, losses: 2, breakevens: 1,
      winRate: "0.25", meanWin: "100000000000000000000000000.000000000001", meanLoss: "-50000000000000000000000000.000000000001", netExpectancyCad: "-0.00000000000025" });
    expect(Decimal.precision).toBe(precision);
  });

  it.each([
    { pnls: ["2", "4"], wins: 2, breakevens: 0, meanWin: "3", expectancy: "3", winRate: "1" },
    { pnls: ["0", "0"], wins: 0, breakevens: 2, meanWin: null, expectancy: "0", winRate: "0" },
  ])("reports NO_LOSSES rather than infinity for $pnls", ({ pnls, wins, breakevens, meanWin, expectancy, winRate }) => {
    expect(summarizePaeResearch(pnls.map((pnl) => trade(pnl)))).toMatchObject({ wins, breakevens, meanWin, meanLoss: null,
      netExpectancyCad: expectancy, winRate, profitFactor: null, profitFactorStatus: "NO_LOSSES" });
  });

  it("reports a zero profit factor for losses only", () => {
    expect(summarizePaeResearch([trade("-1"), trade("-3")])).toMatchObject({ meanWin: null, meanLoss: "-2", winRate: "0", profitFactor: "0", profitFactorStatus: "DEFINED" });
  });

  it("uses only supplied R with positive frozen risk, never planned or reserved denominators", () => {
    const inputs = [
      withLedger({ frozenRisk: "2", realizedR: "1.25" }),
      withLedger({ frozenRisk: "0.000000000001", realizedR: "-0.25" }),
      withLedger({ frozenRisk: null, realizedR: "100" }),
      withLedger({ frozenRisk: "0", realizedR: "100" }),
      withLedger({ frozenRisk: "-1", realizedR: "100" }),
      withLedger({ frozenRisk: "10", realizedR: null }),
    ].map((execution) => trade("0", { execution }));
    expect(summarizePaeResearch(inputs)).toMatchObject({ completedRTrades: 2, missingRiskDenominators: 4, netExpectancyR: "0.5" });
    expect(summarizePaeResearch(inputs.slice(2))).toMatchObject({ completedRTrades: 0, missingRiskDenominators: 4, netExpectancyR: null });
  });

  it("measures holding time from the first BUY to the last SELL, excluding unresolved fills", () => {
    const result = summarizePaeResearch([
      trade("1", { execution: execution({ fills: [fill("BUY", 100.25), fill("SELL", 120), fill("SELL", 160.75)] }) }),
      trade("1", { execution: execution({ fills: [fill("BUY", 200), fill("SELL", 320)] }) }),
      trade("999", { execution: withLedger({ positionQuantity: 1 }, { fills: [fill("BUY", 0), fill("SELL", 20000)] }) }),
    ]);
    expect(result.meanHoldingSeconds).toBe("90.25");
    expect(summarizePaeResearch([trade("0", { execution: execution({ fills: [] }) })]).meanHoldingSeconds).toBeNull();
    expect(summarizePaeResearch([trade("0", { execution: execution({ fills: [fill("BUY", 100)] }) })]).meanHoldingSeconds).toBeNull();
    expect(summarizePaeResearch([trade("0", { execution: execution({ fills: [fill("SELL", 100)] }) })]).meanHoldingSeconds).toBeNull();
  });

  it("follows supplied completed-trade order for losing streaks and resets on breakeven", () => {
    const inputs = [trade("-1"), session(), trade("999", { execution: withLedger({ positionQuantity: 1 }) }), trade("-2"), trade("0"), trade("-1"), trade("1"), trade("-1"), trade("-1"), trade("-1")];
    inputs[0].session.sessionDate = "2026-02-01";
    expect(summarizePaeResearch(inputs).maxLosingStreak).toBe(3);
    expect(summarizePaeResearch(inputs.slice(0, 6)).maxLosingStreak).toBe(2);
  });

  it("counts just one terminal reason per session with session then entry then execution precedence", () => {
    const inputs = [
      session({ reason: "DATA_MISSING", entry: admission({ reason: "NO_CAPACITY" }), execution: execution({ reason: "EXIT_FAILED" }) }),
      session({ entry: admission({ reason: "NO_CAPACITY" }), execution: execution({ reason: "EXIT_FAILED" }) }),
      session({ execution: execution({ reason: "EXIT_FAILED" }) }),
      session({ execution: execution({ reason: "EXIT_FAILED" }) }),
      session(), session({ reason: "__proto__" }), session({ reason: "constructor" }),
    ];
    expect(summarizePaeResearch(inputs).rejections).toEqual(JSON.parse('{"DATA_MISSING":1,"NO_CAPACITY":1,"EXIT_FAILED":2,"__proto__":1,"constructor":1}'));
  });

  it("groups completed totals only, sorts symbols in ASCII order and counts distinct completed dates", () => {
    const inputs = [trade("2"), trade("-1"), trade("4"), trade("0"), trade("999", { execution: withLedger({ positionQuantity: 1 }) })];
    inputs[0].session.symbol = "a";
    inputs[1].session.symbol = "Z";
    inputs[2].session.symbol = "Z";
    inputs[2].session.sessionDate = "2026-01-06";
    inputs[3].session.symbol = "A";
    inputs[4].session.symbol = "UNRESOLVED";
    inputs[4].session.sessionDate = "2026-01-07";
    const before = JSON.stringify(inputs);
    const result = summarizePaeResearch(Object.freeze(inputs));
    expect(result.bySymbol).toEqual([{ symbol: "A", completedTrades: 1, netPnl: "0" }, { symbol: "Z", completedTrades: 2, netPnl: "3" }, { symbol: "a", completedTrades: 1, netPnl: "2" }]);
    expect(result.completedSessionCount).toBe(2);
    expect(JSON.stringify(inputs)).toBe(before);
    expect(summarizePaeResearch(inputs)).toEqual(result);
  });
});
