import { describe, expect, it } from "vitest";
import { simulatePaeExecution } from "../pae-execution";
import { DEFAULT_PAE_ENTRY_POLICY } from "../pae-entry-config";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import type { PaeExecutionInput, PaeExecutionQuote } from "../pae-execution-contracts";

const OPEN = Date.parse("2026-03-09T13:30:00Z") / 1000;
const SIGNAL = OPEN + 3900;
const DECISION = SIGNAL + 1.1;
function quote(time: number, bid = "100.19", ask = "100.20", size = 1000): PaeExecutionQuote {
  return { symbol: "TEST", eventTime: time, receivedTime: time, bid, ask, askSize: size,
    bidSize: size, updateId: `update-${time}`, marketState: "REGULAR", lockedMarketConfirmed: false, clockOffsetMs: 0 };
}
function fixture(): PaeExecutionInput {
  return { version: "pae-execution.v1", entry: {
    session: { symbol: "TEST", sessionDate: "2026-03-09", openTime: OPEN, closeTime: OPEN + 23400, openingPrice: 105 },
    mode: "IMMEDIATE", variant: "PAE-R",
    base: { startTime: OPEN + 2100, endTime: OPEN + 3600, decisionTime: OPEN + 3601, high: 100.7, low: 100, width: 0.7 },
    signal: { barEndTime: SIGNAL, decisionTime: SIGNAL + 1, close: 100.28, volume: 100, entryCeiling: 100.42, volumeBaseline: null },
    quotes: [{ symbol: "TEST", eventTime: DECISION, receivedTime: DECISION, bid: "100.19", ask: "100.20", askSize: 1000, lockedMarketConfirmed: false, clockOffsetMs: 0 }],
    portfolio: { accountId: "synthetic", availableTime: SIGNAL + 1, currency: "CAD", sessionStartEquity: "7000", markedEquity: "7000", equityHighWater: "7000", cashAvailable: "7000", openRisk: "0", grossExposure: "0", dayPnl: "0", openAndPendingPositions: 0, symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false },
    config: { fees: structuredClone(ZERO_PAE_FEE_SCHEDULE), tickRule: { id: "synthetic-cent", increment: "0.01", minPrice: "0", maxPriceExclusive: "1000000" }, policy: { ...DEFAULT_PAE_ENTRY_POLICY } }, asOf: DECISION,
  }, options: { entryLatencySeconds: 0.2, exitLatencySeconds: 0.2, protectionLatencySeconds: 0.1, entryQuoteTimeoutSeconds: 2, entrySlippageTicks: 1, exitSlippageTicks: 1, stopTrigger: "BID", protectionOutcome: "ACKNOWLEDGED" },
    quotes: [quote(SIGNAL + 2)], asOf: SIGNAL + 3 };
}

describe("research PAE execution", () => {
  it("fills one IOC at the execution ask plus ticks, releases reservations, and freezes actual risk", () => {
    const result = simulatePaeExecution(fixture());
    expect(result.status).toBe("OPEN");
    expect(result).toMatchObject({ researchOnly: true, executionAuthorized: false, promotionEligible: false, attemptConsumed: true });
    expect(result.fills).toHaveLength(1);
    expect(result.fills[0]).toMatchObject({ side: "BUY", quantity: 62, price: "100.21" });
    expect(result.ledger).toMatchObject({ cash: "786.98", cashReserved: "0", positionQuantity: 62, frozenRisk: "17.36", reservedRisk: "17.36" });
  });
  it("does not cap a price beyond L or chase a later quote", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2, "100.20", "100.21"), quote(SIGNAL + 3)]; input.asOf = SIGNAL + 4;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "UNFILLED", reason: "IOC_LIMIT_EXCEEDED", fills: [], cancelledEntryQuantity: 62 });
  });
  it("accepts a partial IOC and never tops it up", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2, "100.19", "100.20", 10), quote(SIGNAL + 3)]; input.asOf = SIGNAL + 4;
    const result = simulatePaeExecution(input);
    expect(result.fills).toHaveLength(1); expect(result.ledger?.positionQuantity).toBe(10); expect(result.cancelledEntryQuantity).toBe(52);
  });
  it("retains a late fill of a timely submission without extending the holding deadline", () => {
    const input = fixture(); input.options.entryLatencySeconds = 5; input.quotes = [quote(SIGNAL + 7)]; input.asOf = SIGNAL + 8;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "OPEN", plan: { holdingDeadline: SIGNAL + 900 }, fills: [{ time: SIGNAL + 7 }] });
  });
  it("waits then cancels when no execution quote arrives", () => {
    const input = fixture(); input.quotes = []; input.asOf = SIGNAL + 2;
    expect(simulatePaeExecution(input).status).toBe("WAITING_FOR_ENTRY"); input.asOf = SIGNAL + 5;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "UNFILLED", reason: "ENTRY_QUOTE_TIMEOUT", ledger: { cashReserved: "0" } });
  });
  it("fills targets only after acknowledgement and at T", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3, "100.72", "100.73")]; input.asOf = SIGNAL + 4;
    const result = simulatePaeExecution(input); expect(result.status).toBe("CLOSED");
    expect(result.fills[1]).toMatchObject({ reason: "TARGET", price: "100.7", quantity: 62 }); expect(result.ledger?.realizedPnl).toBe("30.38");
  });
  it("fills gaps at executable bid after exit latency, not at S", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3, "99", "99.01"), quote(SIGNAL + 4, "98", "98.01")]; input.asOf = SIGNAL + 5;
    const result = simulatePaeExecution(input); expect(result.status).toBe("CLOSED");
    expect(result.fills[1]).toMatchObject({ reason: "STOP", price: "97.99" }); expect(result.ledger?.realizedPnl).toBe("-137.64");
  });
  it("continues partial target under one ticket, then uses a separate time-exit ticket", () => {
    const input = fixture(); input.entry.config.fees.buy.minimum = "0.5"; input.entry.config.fees.sell.minimum = "0.5";
    input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3, "100.7", "100.71", 10), quote(SIGNAL + 4, "100.7", "100.71", 10), quote(SIGNAL + 901, "100.3", "100.31")]; input.asOf = SIGNAL + 902;
    const result = simulatePaeExecution(input); expect(result.status).toBe("CLOSED");
    expect(result.fills.map(f => f.feeDelta)).toEqual(["0.5", "0.5", "0", "0.5"]);
    expect(result.fills[3]).toMatchObject({ reason: "TIME", quantity: 42 }); expect(result.ledger?.frozenRisk).toBe("18.36");
  });
  it("does not reuse unchanged displayed liquidity across polls", () => {
    const input = fixture(); const target = quote(SIGNAL + 3, "100.7", "100.71", 10);
    input.quotes = [quote(SIGNAL + 2), target, { ...target, receivedTime: SIGNAL + 3.5 }]; input.asOf = SIGNAL + 4;
    const result = simulatePaeExecution(input); expect(result.fills).toHaveLength(2); expect(result.ledger?.positionQuantity).toBe(52);
  });
  it("preserves the fill and recovery loss when a minimum-ticket partial fails RR", () => {
    const input = fixture(); input.entry.config.fees.buy.minimum = "0.5"; input.entry.config.fees.sell.minimum = "0.5";
    input.quotes = [quote(SIGNAL + 2, "100.19", "100.20", 1), quote(SIGNAL + 3)]; input.asOf = SIGNAL + 4;
    const result = simulatePaeExecution(input); expect(result.status).toBe("CLOSED"); expect(result.fills[1].reason).toBe("RECOVERY"); expect(Number(result.ledger?.realizedPnl)).toBeLessThan(0);
  });
  it("records rejected protection and coordinates emergency exit", () => {
    const input = fixture(); input.options.protectionOutcome = "REJECTED"; input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3)]; input.asOf = SIGNAL + 4;
    const result = simulatePaeExecution(input); expect(result.status).toBe("CLOSED"); expect(result.breaches).toContain("PROTECTION_REJECTED"); expect(result.fills[1].reason).toBe("PROTECTION_FAILURE");
  });
  it("does not fabricate flat-by-close when halted", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2), { ...quote(SIGNAL + 3), marketState: "HALTED" }]; input.asOf = input.entry.session.closeTime;
    const result = simulatePaeExecution(input); expect(result.status).toBe("EXIT_PENDING"); expect(result.ledger?.positionQuantity).toBe(62); expect(result.breaches).toContain("UNCLOSED_AT_SESSION_CLOSE"); expect(result.ledger?.markStale).toBe(true);
  });
  it("future market changes cannot alter an earlier result", () => {
    const input = fixture(); const prior = simulatePaeExecution(input); input.quotes = [...input.quotes, quote(SIGNAL + 100, "1", "1.01")];
    expect(simulatePaeExecution(input)).toEqual(prior);
  });
  it("preserves existing exposure on an out-of-order row or conflicting update id", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3), quote(SIGNAL + 2.5)]; input.asOf = SIGNAL + 4;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "DATA_ERROR", ledger: { positionQuantity: 62 }, fills: [{ side: "BUY" }] });
    input.quotes = [quote(SIGNAL + 2), { ...quote(SIGNAL + 3), updateId: `update-${SIGNAL + 2}` }];
    expect(simulatePaeExecution(input).status).toBe("DATA_ERROR");
  });
  it("ignores malformed unavailable future quotes but retains fills on observed corruption", () => {
    const input = fixture(); const before = simulatePaeExecution(input);
    const bad = { ...quote(SIGNAL + 100), bid: "not-a-decimal" };
    input.quotes = [...input.quotes, bad]; expect(simulatePaeExecution(input)).toEqual(before);
    input.asOf = SIGNAL + 101;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "DATA_ERROR", ledger: { positionQuantity: 62 }, fills: [{ side: "BUY" }] });
  });
  it("orders equal-receipt updates by event time and drains scheduled exits after the batch", () => {
    const input = fixture(); input.quotes = [quote(SIGNAL + 2),
      { ...quote(SIGNAL + 3, "100.7", "100.71"), eventTime: SIGNAL + 2.9 },
      { ...quote(SIGNAL + 3, "99", "99.01"), eventTime: SIGNAL + 2.8, updateId: "stop" }]; input.asOf = SIGNAL + 3;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }] });
    input.options.protectionLatencySeconds = 0; input.options.exitLatencySeconds = 0;
    input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 900, "100.3", "100.31", 0),
      { ...quote(SIGNAL + 900, "100.7", "100.71", 62), updateId: "target-at-deadline" }]; input.asOf = SIGNAL + 900;
    expect(simulatePaeExecution(input).fills[1]).toMatchObject({ reason: "TARGET", price: "100.7" });
  });
  it("requests the marked daily-loss emergency action before protection acknowledgement", () => {
    const input = fixture(); input.entry.portfolio.dayPnl = "-69"; input.options.protectionLatencySeconds = 1.9;
    input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3, "99.50", "99.51")]; input.asOf = SIGNAL + 3.5;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "EXIT_PENDING", events: expect.arrayContaining([expect.objectContaining({ type: "EXIT_REQUESTED", reason: "RISK_LIMIT", time: SIGNAL + 3 })]) });
  });
  it("reports an overdue protection gap even while a recovery exit is pending", () => {
    const input = fixture(); input.entry.config.fees.buy.minimum = "0.5"; input.entry.config.fees.sell.minimum = "0.5";
    input.quotes = [quote(SIGNAL + 2, "100.19", "100.20", 1)]; input.asOf = SIGNAL + 5;
    expect(simulatePaeExecution(input).breaches).toContain("PROTECTION_DEADLINE");
  });
  it("does not invent a positive R denominator for a below-stop anomalous fill", () => {
    const input = fixture(); input.options.entrySlippageTicks = 0; input.quotes = [quote(SIGNAL + 2, "99", "99.01")];
    expect(simulatePaeExecution(input)).toMatchObject({ status: "EXIT_PENDING", ledger: { frozenRisk: null, realizedR: null }, breaches: expect.arrayContaining(["ENTRY_AT_OR_BELOW_STOP"]) });
  });
  it("does not relabel an acknowledged stop residual as a protection-ack gap", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3, "99", "99.01", 1)]; input.asOf = SIGNAL + 5;
    const result = simulatePaeExecution(input); expect(result.status).toBe("EXIT_PENDING");
    expect(result.breaches).not.toContain("PROTECTION_DEADLINE");
  });
  it("ignores future rows with a valid receipt but missing or invalid symbol", () => {
    const input = fixture(); const before = simulatePaeExecution(input);
    expect(simulatePaeExecution({ ...input, quotes: [...input.quotes, { receivedTime: SIGNAL + 100, bid: "bad" }] })).toEqual(before);
    expect(simulatePaeExecution({ ...input, quotes: [...input.quotes, { ...quote(SIGNAL + 100), symbol: 123 }] })).toEqual(before);
  });
  it("records realized-loss suspension even when a stop fills the whole residual", () => {
    const input = fixture(); input.entry.portfolio.equityHighWater = "7350"; input.options.exitLatencySeconds = 0;
    input.quotes = [quote(SIGNAL + 2), quote(SIGNAL + 3, "98", "98.01")]; input.asOf = SIGNAL + 3;
    const result = simulatePaeExecution(input); expect(result.status).toBe("CLOSED");
    expect(result.breaches).toEqual(expect.arrayContaining(["MARKED_DRAWDOWN_SUSPENSION", "DAILY_EMERGENCY_LOSS_LIMIT"]));
  });
  it.each([null, {}, { version: "wrong" }])("rejects malformed inputs safely: %j", raw => {
    expect(simulatePaeExecution(raw)).toMatchObject({ status: "INVALID_INPUT", executionAuthorized: false });
  });
});
