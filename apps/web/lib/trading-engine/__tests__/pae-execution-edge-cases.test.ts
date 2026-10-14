import { describe, expect, it } from "vitest";
import { PaeExecutionInputSchema, simulatePaeExecution } from "../pae-execution";
import { DEFAULT_PAE_ENTRY_POLICY } from "../pae-entry-config";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import type { PaeExecutionInput, PaeExecutionQuote } from "../pae-execution-contracts";

const OPEN = Date.parse("2026-03-09T13:30:00Z") / 1000;
const SIGNAL = OPEN + 3900;
const DECISION = SIGNAL + 1.1;
const FILL = SIGNAL + 2;
const DEADLINE = SIGNAL + 900;

function quote(time: number, bid = "100.19", ask = "100.20", size = 1000): PaeExecutionQuote {
  return {
    symbol: "TEST", eventTime: time, receivedTime: time, bid, ask, askSize: size,
    bidSize: size, updateId: `update-${time}`, marketState: "REGULAR",
    lockedMarketConfirmed: false, clockOffsetMs: 0,
  };
}

// Local copy of the execution fixture: no dependency on another test's module or mutable state.
function fixture(): PaeExecutionInput {
  return {
    version: "pae-execution.v1",
    entry: {
      session: { symbol: "TEST", sessionDate: "2026-03-09", openTime: OPEN, closeTime: OPEN + 23400, openingPrice: 105 },
      mode: "IMMEDIATE", variant: "PAE-R",
      base: { startTime: OPEN + 2100, endTime: OPEN + 3600, decisionTime: OPEN + 3601, high: 100.7, low: 100, width: 0.7 },
      signal: { barEndTime: SIGNAL, decisionTime: SIGNAL + 1, close: 100.28, volume: 100, entryCeiling: 100.42, volumeBaseline: null },
      quotes: [{ symbol: "TEST", eventTime: DECISION, receivedTime: DECISION, bid: "100.19", ask: "100.20", askSize: 1000, lockedMarketConfirmed: false, clockOffsetMs: 0 }],
      portfolio: {
        accountId: "synthetic", availableTime: SIGNAL + 1, currency: "CAD",
        sessionStartEquity: "7000", markedEquity: "7000", equityHighWater: "7000",
        cashAvailable: "7000", openRisk: "0", grossExposure: "0", dayPnl: "0",
        openAndPendingPositions: 0, symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false,
      },
      config: {
        fees: structuredClone(ZERO_PAE_FEE_SCHEDULE),
        tickRule: { id: "synthetic-cent", increment: "0.01", minPrice: "0", maxPriceExclusive: "1000000" },
        policy: { ...DEFAULT_PAE_ENTRY_POLICY },
      },
      asOf: DECISION,
    },
    options: {
      entryLatencySeconds: 0.2, exitLatencySeconds: 0.2, protectionLatencySeconds: 0.1,
      entryQuoteTimeoutSeconds: 2, entrySlippageTicks: 1, exitSlippageTicks: 1,
      stopTrigger: "BID", protectionOutcome: "ACKNOWLEDGED",
    },
    quotes: [quote(FILL)], asOf: SIGNAL + 3,
  };
}

function expectInvalid(raw: unknown) {
  expect(simulatePaeExecution(raw)).toMatchObject({
    status: "INVALID_INPUT", reason: "INVALID_INPUT", entryResult: null, plan: null,
    attemptConsumed: false, modelSha256: null, fills: [], events: [], ledger: null, portfolioDelta: null,
    researchOnly: true, executionAuthorized: false, promotionEligible: false,
  });
}

describe("PAE execution adversarial input contracts", () => {
  it.each([null, [], {}, { version: "pae-execution.v2" }])("rejects malformed envelopes: %j", expectInvalid);

  it.each([
    { version: "wrong" }, { quotes: null }, { quotes: {} }, { asOf: -1 },
    { asOf: NaN }, { asOf: Infinity }, { asOf: 8.64e12 + 1 }, { unexpected: true }, { entry: null },
  ])("rejects invalid envelope fields: %j", patch => expectInvalid({ ...fixture(), ...patch }));

  it.each(["entryLatencySeconds", "exitLatencySeconds", "protectionLatencySeconds", "entryQuoteTimeoutSeconds"] as const)(
    "bounds %s and rejects nonnumeric/nonfinite latency", field => {
      for (const value of [-0.01, 30.01, NaN, Infinity, "0", null, undefined]) {
        const input = fixture();
        expectInvalid({ ...input, options: { ...input.options, [field]: value } });
      }
      for (const value of [0, 30]) {
        const input = fixture();
        expect(PaeExecutionInputSchema.safeParse({ ...input, options: { ...input.options, [field]: value } }).success).toBe(true);
      }
    },
  );

  it.each(["entrySlippageTicks", "exitSlippageTicks"] as const)("requires bounded integer %s", field => {
    for (const value of [-1, 0.5, 10001, Infinity, "1", undefined]) {
      const input = fixture();
      expectInvalid({ ...input, options: { ...input.options, [field]: value } });
    }
  });

  it.each([{ stopTrigger: "LAST" }, { protectionOutcome: "PENDING" }, { extra: true }])(
    "rejects unsupported or unknown options: %j", patch => {
      const input = fixture();
      expectInvalid({ ...input, options: { ...input.options, ...patch } });
    },
  );

  it("caps the quote envelope without eagerly validating unavailable payloads", () => {
    const input = fixture();
    expectInvalid({ ...input, quotes: Array.from({ length: 10001 }, () => null) });
    expect(PaeExecutionInputSchema.safeParse({ ...input, quotes: [null, { bid: "bad" }] }).success).toBe(true);
  });

  it("rejects execution asOf before the entry snapshot", () => {
    const input = fixture(); input.asOf = DECISION - 0.1;
    expectInvalid(input);
  });

  it.each(["KILL_SWITCH", "ENTRY_ATTEMPT_ALREADY_USED", "WAITING_FOR_QUOTE"])(
    "returns NOT_PLANNED without consuming an attempt or reserving capital: %s", reason => {
      const input = fixture();
      if (reason === "KILL_SWITCH") input.entry.portfolio.killSwitchActive = true;
      if (reason === "ENTRY_ATTEMPT_ALREADY_USED") input.entry.portfolio.entryAttemptAlreadyUsed = true;
      if (reason === "WAITING_FOR_QUOTE") input.entry.quotes = [];
      expect(simulatePaeExecution(input)).toMatchObject({
        status: "NOT_PLANNED", reason, plan: null, attemptConsumed: false,
        fills: [], ledger: null, portfolioDelta: null, modelSha256: null,
      });
    },
  );
});

describe("PAE execution latency, reservations and residual exits", () => {
  it("keeps cash and risk reserved while waiting, then releases portfolio capacity at timeout", () => {
    const input = fixture(); input.quotes = []; input.asOf = SIGNAL + 2;
    const waiting = simulatePaeExecution(input);
    expect(waiting.status).toBe("WAITING_FOR_ENTRY");
    expect(waiting.attemptConsumed).toBe(true);
    expect(waiting.ledger).toMatchObject({ cash: "7000", cashReserved: waiting.plan!.cashReservation, reservedRisk: waiting.plan!.plannedLoss });
    expect(waiting.portfolioDelta).toMatchObject({ cash: "0", openPositions: 1, plannedRisk: waiting.plan!.plannedLoss, investedReservedCapital: waiting.plan!.cashReservation });
    input.asOf = DECISION + input.options.entryLatencySeconds + input.options.entryQuoteTimeoutSeconds;
    const expired = simulatePaeExecution(input);
    expect(expired).toMatchObject({ status: "UNFILLED", reason: "ENTRY_QUOTE_TIMEOUT", cancelledEntryQuantity: 62, ledger: { cashReserved: "0", reservedRisk: waiting.plan!.plannedLoss }, portfolioDelta: { openPositions: 0, plannedRisk: "0" } });
  });

  it("cancels an adverse-slippage price beyond the limit instead of clipping or chasing", () => {
    const input = fixture(); input.options.entrySlippageTicks = 2;
    input.quotes = [quote(FILL), quote(FILL + 0.5, "100.18", "100.19")];
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "UNFILLED", reason: "IOC_LIMIT_EXCEEDED", fills: [], cancelledEntryQuantity: 62, ledger: { cash: "7000", cashReserved: "0" } });
    expect(result.events.filter(event => event.type === "IOC_SUBMITTED")).toHaveLength(1);
  });

  it("preserves a fee-heavy partial IOC and closes it in recovery without topping up", () => {
    const input = fixture(); input.entry.config.fees.buy.minimum = "0.5"; input.entry.config.fees.sell.minimum = "0.5";
    input.options.exitLatencySeconds = 0;
    input.quotes = [quote(FILL, "100.19", "100.20", 1), quote(FILL + 1)];
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "CLOSED", cancelledEntryQuantity: 61, ledger: { entryQuantity: 1, positionQuantity: 0, frozenRisk: "1.28", realizedPnl: "-1.03" } });
    expect(result.breaches).toContain("FILLED_ECONOMICS_FAILED");
    expect(result.fills.map(fill => [fill.reason, fill.quantity, fill.feeDelta])).toEqual([["ENTRY", 1, "0.5"], ["RECOVERY", 1, "0.5"]]);
  });

  it("records rejected protection, preserving residual exposure until a valid recovery bid", () => {
    const input = fixture(); input.options.protectionOutcome = "REJECTED";
    input.quotes = [quote(FILL), quote(FILL + 1, "100.3", "100.31")]; input.asOf = FILL + 1;
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "CLOSED", protectionActive: false });
    expect(result.breaches).toContain("PROTECTION_REJECTED");
    expect(result.fills[1]).toMatchObject({ reason: "PROTECTION_FAILURE", price: "100.29", quantity: 62 });
  });

  it("accepts ACK exactly at the two-second deadline before the protection timeout", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 2;
    input.quotes = [quote(FILL), quote(FILL + 2, "100.3", "100.31")]; input.asOf = FILL + 2;
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "OPEN", protectionActive: true, fills: [{ side: "BUY" }] });
    expect(result.breaches).not.toContain("PROTECTION_DEADLINE");
    expect(result.events).toContainEqual({ type: "PROTECTION_ACKNOWLEDGED", time: FILL + 2, quantity: 62, reason: null });
  });

  it("reports real unclosed exposure at early session close during a halt", () => {
    const input = fixture(); input.entry.session.closeTime = OPEN + 12600;
    input.quotes = [quote(FILL), { ...quote(FILL + 1), marketState: "HALTED" }]; input.asOf = input.entry.session.closeTime;
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "EXIT_PENDING", ledger: { positionQuantity: 62, markStale: true }, portfolioDelta: { openPositions: 1, plannedRisk: "17.36" } });
    expect(result.breaches).toEqual(expect.arrayContaining(["HOLDING_DEADLINE_EXCEEDED", "UNCLOSED_AT_SESSION_CLOSE"]));
    expect(result.fills).toHaveLength(1);
  });

  it("acknowledges zero-latency protection between equal-time updates and closes only once", () => {
    const input = fixture();
    input.options.entryLatencySeconds = 0; input.options.protectionLatencySeconds = 0; input.options.exitLatencySeconds = 0;
    input.quotes = [{ ...quote(DECISION), updateId: "a-entry" }, { ...quote(DECISION, "100.7", "100.71"), updateId: "b-target" }, { ...quote(DECISION, "99", "99.01"), updateId: "c-stop" }];
    input.asOf = DECISION;
    const result = simulatePaeExecution(input);
    expect(result.status).toBe("CLOSED");
    expect(result.fills.map(fill => [fill.side, fill.reason, fill.time])).toEqual([["BUY", "ENTRY", DECISION], ["SELL", "TARGET", DECISION]]);
    expect(result.events.map(event => event.type)).toEqual(["IOC_SUBMITTED", "IOC_RECONCILED", "PROTECTION_ACKNOWLEDGED", "POSITION_CLOSED"]);
    expect(result.ledger?.positionQuantity).toBe(0);
  });

  it("cannot sell a target touch before ACK, but evaluates the still-fresh bid at ACK", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 1;
    input.quotes = [quote(FILL), quote(FILL + 0.5, "100.7", "100.71")]; input.asOf = FILL + 0.5;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "OPEN", protectionActive: false, fills: [{ side: "BUY" }] });
    input.asOf = FILL + 1;
    expect(simulatePaeExecution(input).fills[1]).toMatchObject({ reason: "TARGET", time: FILL + 1, price: "100.7" });
  });

  it("does not resurrect a target touch that has become stale by ACK", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 1.9;
    input.quotes = [quote(FILL), quote(FILL + 0.1, "100.7", "100.71")]; input.asOf = FILL + 1.9;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "OPEN", protectionActive: true, fills: [{ side: "BUY" }], ledger: { markStale: true } });
  });

  it("times out protection after two seconds and ignores a later ACK during emergency closing", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 3;
    input.quotes = [quote(FILL), quote(FILL + 2.3, "100.7", "100.71", 10), quote(FILL + 3.1, "100.7", "100.71")]; input.asOf = FILL + 3.1;
    const result = simulatePaeExecution(input);
    expect(result.status).toBe("CLOSED");
    expect(result.breaches).toContain("PROTECTION_DEADLINE");
    expect(result.fills.slice(1).map(fill => [fill.reason, fill.quantity, fill.price])).toEqual([["PROTECTION_FAILURE", 10, "100.69"], ["PROTECTION_FAILURE", 52, "100.69"]]);
    expect(result.events.filter(event => event.type === "PROTECTION_ACKNOWLEDGED")).toEqual([]);
  });

  it.each(["STOP", "TIME"] as const)("keeps a partial %s exit pending under one ticket without reusing bids", reason => {
    const input = fixture(); input.entry.config.fees.sell.minimum = "0.5";
    const trigger = reason === "STOP" ? FILL + 1 : DEADLINE;
    const bid = reason === "STOP" ? "99.9" : "100.3";
    const ask = reason === "STOP" ? "99.91" : "100.31";
    const firstExit = quote(trigger + 0.3, bid, ask, 10);
    input.quotes = [quote(FILL), quote(trigger, bid, ask), firstExit, { ...firstExit, receivedTime: trigger + 0.4 }]; input.asOf = trigger + 0.4;
    const partial = simulatePaeExecution(input);
    expect(partial).toMatchObject({ status: "EXIT_PENDING", protectionActive: false, ledger: { positionQuantity: 52 } });
    expect(partial.fills).toHaveLength(2);
    expect(partial.fills[1]).toMatchObject({ reason, orderId: `exit-${reason}`, quantity: 10, feeDelta: "0.5" });
    input.quotes = [...input.quotes, quote(trigger + 1, "100.7", "100.71")]; input.asOf = trigger + 1;
    const closed = simulatePaeExecution(input);
    expect(closed.status).toBe("CLOSED");
    expect(closed.fills[2]).toMatchObject({ reason, orderId: `exit-${reason}`, quantity: 52, price: "100.69", feeDelta: "0" });
    expect(closed.events.filter(event => event.type === "EXIT_REQUESTED")).toHaveLength(1);
    expect(closed.ledger?.frozenRisk).toBe(partial.ledger?.frozenRisk);
  });

  it("keeps exposure through a halt and fills the pending time exit on recovery", () => {
    const input = fixture();
    input.quotes = [quote(FILL), { ...quote(FILL + 1), marketState: "HALTED" }]; input.asOf = DEADLINE + 1;
    const halted = simulatePaeExecution(input);
    expect(halted).toMatchObject({ status: "EXIT_PENDING", ledger: { positionQuantity: 62, markStale: true } });
    expect(halted.breaches).toContain("HOLDING_DEADLINE_EXCEEDED");
    input.quotes = [...input.quotes, quote(DEADLINE + 2, "100.3", "100.31")]; input.asOf = DEADLINE + 2;
    const recovered = simulatePaeExecution(input);
    expect(recovered).toMatchObject({ status: "CLOSED", ledger: { positionQuantity: 0, markStale: false } });
    expect(recovered.fills[1]).toMatchObject({ reason: "TIME", price: "100.29", time: DEADLINE + 2 });
  });

  it("cancels a zero-size IOC and never fills from subsequent liquidity", () => {
    const input = fixture(); input.quotes = [quote(FILL, "100.19", "100.20", 0), quote(FILL + 1)];
    expect(simulatePaeExecution(input)).toMatchObject({ status: "UNFILLED", reason: "IOC_NO_LIQUIDITY", fills: [], cancelledEntryQuantity: 62, ledger: { cashReserved: "0", reservedRisk: "17.36" }, portfolioDelta: { openPositions: 0, plannedRisk: "0" } });
  });

  it("waits on zero bid size during a triggered stop, then consumes only a newer bid", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    input.quotes = [quote(FILL), { ...quote(FILL + 1, "99.9", "99.91"), bidSize: 0 }];
    expect(simulatePaeExecution(input)).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }], ledger: { positionQuantity: 62 } });
    input.quotes = [...input.quotes, quote(FILL + 2, "99.8", "99.81")]; input.asOf = FILL + 2;
    expect(simulatePaeExecution(input).fills[1]).toMatchObject({ reason: "STOP", price: "99.79", quantity: 62 });
  });

  it("flattens recovered exposure by the early-session emergency boundary, not a hardcoded regular close", () => {
    const input = fixture(); input.entry.session.closeTime = OPEN + 12600;
    const emergency = input.entry.session.closeTime - 600;
    input.quotes = [quote(FILL), { ...quote(FILL + 1), marketState: "HALTED" }, quote(emergency, "100.3", "100.31")]; input.asOf = emergency;
    const result = simulatePaeExecution(input);
    // The earlier holding deadline already owns this residual; emergency flatten must not submit another exit.
    expect(result).toMatchObject({ status: "CLOSED", ledger: { positionQuantity: 0 } });
    expect(result.fills[1]).toMatchObject({ reason: "TIME", time: emergency, quantity: 62 });
    expect(result.events.filter(event => event.type === "EXIT_REQUESTED")).toHaveLength(1);
    expect(result.breaches).not.toContain("UNCLOSED_AT_SESSION_CLOSE");
  });
});

describe("PAE execution quote validity and causal data errors", () => {
  it.each<[string, Partial<PaeExecutionQuote>]>([
    ["INVALID_QUOTE_TIME", { eventTime: FILL + 1 }],
    ["INVALID_QUOTE_PRICE", { bid: "0" }],
    ["INVALID_QUOTE_PRICE", { ask: "-1" }],
    ["CROSSED_QUOTE", { bid: "100.21" }],
    ["UNCONFIRMED_LOCKED_QUOTE", { bid: "100.20" }],
    ["STALE_QUOTE", { eventTime: FILL - 1.01 }],
    ["CLOCK_NOT_SYNCHRONIZED", { clockOffsetMs: 251 }],
    ["CLOCK_NOT_SYNCHRONIZED", { clockOffsetMs: -251 }],
    ["QUOTE_OFF_TICK", { bid: "100.191" }],
    ["QUOTE_OFF_TICK", { ask: "100.201" }],
    ["TICK_RULE_NOT_APPLICABLE", { bid: "1000000", ask: "1000000.01" }],
    ["HALTED", { marketState: "HALTED" }],
  ])("rejects %s execution quotes without inventing fills", (reason, patch) => {
    const input = fixture(); input.quotes = [{ ...quote(FILL), ...patch }, quote(FILL + 0.5)];
    const result = simulatePaeExecution(input);
    expect(result.quoteRejections).toEqual([{ quoteIndex: 0, reason }]);
    expect(result.fills).toHaveLength(1);
    expect(result.fills[0]).toMatchObject({ side: "BUY", time: FILL + 0.5 });
  });

  it("rejects quotes below a supplied tick band", () => {
    const input = fixture(); input.entry.config.tickRule.minPrice = "99";
    input.quotes = [quote(FILL, "98.9", "98.91"), quote(FILL + 0.5)];
    expect(simulatePaeExecution(input).quoteRejections).toEqual([{ quoteIndex: 0, reason: "TICK_RULE_NOT_APPLICABLE" }]);
  });

  it("accepts confirmed locked quotes and the exact freshness/clock boundaries", () => {
    const input = fixture();
    input.quotes = [{ ...quote(FILL, "100.20", "100.20"), lockedMarketConfirmed: true, clockOffsetMs: -250 }];
    expect(simulatePaeExecution(input)).toMatchObject({ status: "OPEN", quoteRejections: [], fills: [{ price: "100.21" }] });
    input.quotes = [quote(FILL), { ...quote(FILL + 1, "100.7", "100.71"), eventTime: FILL, clockOffsetMs: 250 }]; input.asOf = FILL + 1;
    expect(simulatePaeExecution(input).fills[1]).toMatchObject({ reason: "TARGET" });
  });

  it.each(["0.01", "0.02"])("refuses nonpositive adverse exit prices for bid %s while retaining exposure", bid => {
    const input = fixture(); input.options.exitLatencySeconds = 0; input.options.exitSlippageTicks = 2;
    input.quotes = [quote(FILL), quote(FILL + 1, bid, "0.03")];
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }], ledger: { positionQuantity: 62 } });
    expect(result.breaches).toContain("EXIT_PRICE_OUTSIDE_TICK_MODEL");
    input.quotes = [...input.quotes, quote(FILL + 2, "99.8", "99.81")]; input.asOf = FILL + 2;
    expect(simulatePaeExecution(input).fills[1]).toMatchObject({ reason: "STOP", price: "99.78" });
  });

  it("ignores malformed pre-decision, future and other-symbol rows without changing state", () => {
    const input = fixture(); const baseline = simulatePaeExecution(input);
    const bad = { bid: "not-a-decimal", symbol: "TEST", receivedTime: DECISION - 1 };
    const raw = { ...input, quotes: [bad, ...input.quotes, { ...bad, receivedTime: input.asOf + 1 }, { ...bad, receivedTime: FILL + 0.5, symbol: "OTHER" }] };
    expect(simulatePaeExecution(raw)).toEqual(baseline);
  });

  it("does not execute historical event times even when received after arrival", () => {
    const input = fixture();
    input.quotes = [{ ...quote(FILL), eventTime: DECISION }, quote(FILL + 0.1)];
    expect(simulatePaeExecution(input).fills[0].time).toBe(FILL + 0.1);
    input.quotes = [quote(DECISION), quote(FILL)];
    expect(simulatePaeExecution(input).fills[0].time).toBe(FILL);
  });

  it.each([null, { receivedTime: "invalid", symbol: "TEST" }, { ...quote(FILL + 1), bid: "bad" }, { ...quote(FILL + 1), bidSize: -1 }, { ...quote(FILL + 1), askSize: 0.5 }, { ...quote(FILL + 1), updateId: "" }, { ...quote(FILL + 1), extra: true }])(
    "retains executed fills and exposure on a malformed observed row: %j", bad => {
      const input = fixture();
      const result = simulatePaeExecution({ ...input, quotes: [...input.quotes, bad], asOf: DEADLINE + 1 });
      expect(result).toMatchObject({ status: "DATA_ERROR", reason: "INVALID_QUOTE_ROW", fills: [{ side: "BUY", quantity: 62 }], ledger: { positionQuantity: 62, cash: "786.98", cashReserved: "0" } });
      expect(result.fills).toHaveLength(1);
      expect(result.events.some(event => event.reason === "TIME")).toBe(false);
    },
  );

  it("retains earlier same-batch fills when a later row is malformed", () => {
    const input = fixture();
    const result = simulatePaeExecution({ ...input, quotes: [{ ...quote(FILL), updateId: "entry" }, { ...quote(FILL), bidSize: "bad" }] });
    expect(result).toMatchObject({ status: "DATA_ERROR", reason: "INVALID_QUOTE_ROW", ledger: { positionQuantity: 62 }, fills: [{ side: "BUY" }] });
  });

  it.each(["OUT_OF_ORDER_QUOTES", "CONFLICTING_UPDATE_ID"])("retains a partial realized exit on %s", reason => {
    const input = fixture(); const target = quote(FILL + 1, "100.7", "100.71", 10);
    input.quotes = [quote(FILL), target, reason === "OUT_OF_ORDER_QUOTES" ? quote(FILL + 0.5) : { ...target, receivedTime: FILL + 1.1, bidSize: 11 }]; input.asOf = FILL + 2;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "DATA_ERROR", reason, ledger: { positionQuantity: 52, realizedPnl: "4.9" }, fills: [{ side: "BUY" }, { side: "SELL", quantity: 10 }] });
  });
});

describe("PAE execution marked policy and deterministic ordering", () => {
  it("acts on baseline daily loss plus marked PnL before ACK and retains the action across corruption", () => {
    const input = fixture(); input.entry.portfolio.dayPnl = "-69"; input.options.protectionLatencySeconds = 3;
    input.quotes = [quote(FILL), quote(FILL + 1, "99.5", "99.51")]; input.asOf = FILL + 1;
    const pending = simulatePaeExecution(input);
    expect(pending).toMatchObject({ status: "EXIT_PENDING", ledger: { positionQuantity: 62, netTradePnl: "-44.02" } });
    expect(pending.breaches).toContain("DAILY_EMERGENCY_LOSS_LIMIT");
    expect(pending.events).toContainEqual({ type: "EXIT_REQUESTED", time: FILL + 1, quantity: 62, reason: "RISK_LIMIT" });
    const corrupted = simulatePaeExecution({ ...input, quotes: [...input.quotes, { ...quote(FILL + 1.1), ask: "bad" }], asOf: FILL + 1.1 });
    expect(corrupted).toMatchObject({ status: "DATA_ERROR", fills: pending.fills, ledger: { positionQuantity: 62, netTradePnl: "-44.02" } });
    expect(corrupted.events).toEqual(pending.events);
    input.quotes = [...input.quotes, quote(FILL + 2, "100.7", "100.71")]; input.asOf = FILL + 2;
    expect(simulatePaeExecution(input).fills[1]).toMatchObject({ reason: "RISK_LIMIT", quantity: 62, price: "100.69" });
  });

  it("records a protection deadline even while a marked-risk exit remains pending", () => {
    const input = fixture(); input.entry.portfolio.dayPnl = "-69";
    input.options.protectionLatencySeconds = 3; input.options.exitLatencySeconds = 10;
    input.quotes = [quote(FILL), quote(FILL + 1, "99.5", "99.51")]; input.asOf = FILL + 3;
    const result = simulatePaeExecution(input);
    expect(result.status).toBe("EXIT_PENDING");
    expect(result.breaches).toEqual(expect.arrayContaining(["DAILY_EMERGENCY_LOSS_LIMIT", "PROTECTION_DEADLINE"]));
    expect(result.events.filter(event => event.type === "EXIT_REQUESTED").map(event => event.reason)).toEqual(["RISK_LIMIT"]);
  });

  it("records marked drawdown from the existing high-water without resetting it", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 1.9;
    input.quotes = [quote(FILL), quote(FILL + 1, "94.5", "94.51")]; input.asOf = FILL + 1;
    const result = simulatePaeExecution(input);
    expect(result.breaches).toEqual(expect.arrayContaining(["MARKED_DRAWDOWN_SUSPENSION", "DAILY_EMERGENCY_LOSS_LIMIT"]));
    expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ reason: "RISK_LIMIT" })]));
  });

  it("preserves below-stop anomalous fills, exits in recovery, and never invents positive risk or R", () => {
    const input = fixture(); input.options.entrySlippageTicks = 0;
    input.quotes = [quote(FILL, "99", "99.01"), quote(FILL + 1, "99.1", "99.11")]; input.asOf = FILL + 1;
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "CLOSED", ledger: { frozenRisk: null, realizedR: null, reservedRisk: "17.36", positionQuantity: 0 } });
    expect(result.breaches).toEqual(expect.arrayContaining(["NONPOSITIVE_FILLED_RISK", "ENTRY_AT_OR_BELOW_STOP"]));
    expect(result.fills.map(fill => [fill.reason, fill.price, fill.quantity])).toEqual([["ENTRY", "99.01", 62], ["RECOVERY", "99.09", 62]]);
    expect(result.plan).toMatchObject({ stop: "99.94", target: "100.7" });
  });

  it.each(["eventTime", "updateId"] as const)("orders receipt ties by %s independently of input row order", key => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    const stop = { ...quote(FILL + 1, "99.9", "99.91"), eventTime: key === "eventTime" ? FILL + 0.8 : FILL + 1, updateId: "a-stop" };
    const target = { ...quote(FILL + 1, "100.7", "100.71"), eventTime: key === "eventTime" ? FILL + 0.9 : FILL + 1, updateId: "z-target" };
    input.quotes = [quote(FILL), target, stop]; input.asOf = FILL + 1;
    const reversed = simulatePaeExecution(input);
    input.quotes = [quote(FILL), stop, target];
    expect(simulatePaeExecution(input)).toEqual(reversed);
    // An earlier stop owns the shares. With earlier event times, execution must await a new causal quote.
    if (key === "updateId") expect(reversed.fills[1]).toMatchObject({ reason: "STOP", price: "99.89" });
    else expect(reversed).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }] });
    expect(reversed.events.filter(event => event.type === "EXIT_REQUESTED").map(event => event.reason)).toEqual(["STOP"]);
  });

  it("uses stable row ties without treating duplicate equal-time updates as new liquidity", () => {
    const input = fixture();
    const target = quote(FILL + 1, "100.7", "100.71", 10);
    input.quotes = [quote(FILL), target, { ...target }, { ...target }]; input.asOf = FILL + 1;
    const result = simulatePaeExecution(input);
    expect(result).toMatchObject({ status: "OPEN", protectionActive: true, ledger: { positionQuantity: 52 } });
    expect(result.fills).toHaveLength(2);
    expect(result.fills[1]).toMatchObject({ reason: "TARGET", quantity: 10 });
  });

  it("rejects conflicting identical-source ties after preserving the first recorded fill", () => {
    const input = fixture(); const target = quote(FILL + 1, "100.7", "100.71", 10);
    input.quotes = [quote(FILL), target, { ...target, bidSize: 20 }]; input.asOf = FILL + 1;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "DATA_ERROR", reason: "CONFLICTING_UPDATE_ID", ledger: { positionQuantity: 52 }, fills: [{ side: "BUY" }, { reason: "TARGET", quantity: 10 }] });
  });

  it("drains equal-receipt market updates before scheduled time exit and never reuses their liquidity", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    const target = { ...quote(DEADLINE, "100.7", "100.71", 10), updateId: "a-target" };
    const last = { ...quote(DEADLINE, "100.3", "100.31", 0), updateId: "z-empty" };
    input.quotes = [quote(FILL), last, target]; input.asOf = DEADLINE;
    const partial = simulatePaeExecution(input);
    expect(partial).toMatchObject({ status: "EXIT_PENDING", ledger: { positionQuantity: 52 } });
    expect(partial.fills.map(fill => fill.reason)).toEqual(["ENTRY", "TARGET"]);
    expect(partial.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "EXIT_REQUESTED", reason: "TIME", quantity: 52 })]));
    input.quotes = [...input.quotes, { ...last, receivedTime: DEADLINE + 0.1 }, quote(DEADLINE + 0.2, "100.3", "100.31")]; input.asOf = DEADLINE + 0.2;
    expect(simulatePaeExecution(input).fills[2]).toMatchObject({ reason: "TIME", quantity: 52, price: "100.29" });
  });
});
