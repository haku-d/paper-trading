import { describe, expect, it } from "vitest";
import { createPaeExecutionReplay, simulatePaeExecution } from "../pae-execution";
import { DEFAULT_PAE_ENTRY_POLICY } from "../pae-entry-config";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import type { PaeExecutionInput, PaeExecutionQuote } from "../pae-execution-contracts";

const OPEN = Date.parse("2026-03-09T13:30:00Z") / 1000;
const SIGNAL = OPEN + 3900;
const DECISION = SIGNAL + 1.1;
const FILL = SIGNAL + 2;
const DEADLINE = SIGNAL + 900;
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
    quotes: [quote(FILL)], asOf: FILL + 1 };
}
function fill(replay: ReturnType<typeof createPaeExecutionReplay>) {
  replay.phase(FILL, "BEFORE_QUOTES"); replay.quote(quote(FILL), 0); replay.phase(FILL, "AFTER_QUOTES");
}

describe("incremental PAE execution replay", () => {
  it("plans and reserves once without consuming the envelope's execution rows or advancing on result", () => {
    const replay = createPaeExecutionReplay(fixture());
    const initial = replay.result(DECISION);
    expect(initial).toMatchObject({ status: "WAITING_FOR_ENTRY", attemptConsumed: true, fills: [], ledger: { cashReserved: "6275.1502" } });
    const timeout = DECISION + 0.2 + 2;
    expect(replay.nextTimerTime()).toBe(timeout);
    expect(replay.result(DEADLINE).status).toBe("WAITING_FOR_ENTRY");
    expect(replay.result(DECISION)).toEqual(initial);
    replay.phase(timeout, "BEFORE_QUOTES");
    expect(replay.result(timeout).status).toBe("WAITING_FOR_ENTRY");
    replay.phase(timeout, "AFTER_QUOTES");
    expect(replay.result(timeout)).toMatchObject({ status: "UNFILLED", reason: "ENTRY_QUOTE_TIMEOUT", portfolioDelta: { openPositions: 0, plannedRisk: "0" } });
    expect(replay.nextTimerTime()).toBeNull();
  });

  it("matches the wrapper when driven through equal-time phases", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 0; input.options.exitLatencySeconds = 0;
    input.quotes = [quote(FILL), quote(DEADLINE, "100.3", "100.31", 0), { ...quote(DEADLINE, "100.7", "100.71"), updateId: "target" }];
    input.asOf = DEADLINE;
    const replay = createPaeExecutionReplay(input);
    replay.phase(FILL, "BEFORE_QUOTES"); replay.quote(input.quotes[0], 0); replay.phase(FILL, "AFTER_QUOTES");
    replay.phase(DEADLINE, "BEFORE_QUOTES"); replay.quote(input.quotes[1], 1); replay.quote(input.quotes[2], 2);
    expect(replay.result(DEADLINE).fills[1].reason).toBe("TARGET");
    replay.phase(DEADLINE, "AFTER_QUOTES");
    expect(replay.result(input.asOf)).toEqual(simulatePaeExecution(input));
    expect(replay.nextTimerTime()).toBeNull();
  });

  it("does not auto-drain positive-latency ACKs on a quote, but does ACK zero latency between updates", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 1;
    const replay = createPaeExecutionReplay(input); fill(replay);
    replay.quote(quote(FILL + 1, "100.7", "100.71"), 1);
    expect(replay.result(FILL + 1).fills).toHaveLength(1);
    replay.phase(FILL + 1, "BEFORE_QUOTES");
    expect(replay.result(FILL + 1).fills[1]).toMatchObject({ reason: "TARGET", time: FILL + 1 });
    input.options.protectionLatencySeconds = 0;
    const immediate = createPaeExecutionReplay(input); immediate.quote(quote(FILL), 0);
    expect(immediate.result(FILL).protectionActive).toBe(true);
    immediate.quote({ ...quote(FILL, "100.7", "100.71"), updateId: "next" }, 1);
    expect(immediate.result(FILL).status).toBe("CLOSED");
  });

  it("recomputes deadline breaches and mark staleness without making exit decisions or persisting observations", () => {
    const replay = createPaeExecutionReplay(fixture()); fill(replay);
    const before = replay.result(FILL);
    const overdue = replay.result(OPEN + 23400);
    expect(overdue).toMatchObject({ status: "OPEN", protectionActive: false, ledger: { markStale: true }, fills: [{ side: "BUY" }] });
    expect(overdue.breaches).toEqual(expect.arrayContaining(["PROTECTION_DEADLINE", "HOLDING_DEADLINE_EXCEEDED", "UNCLOSED_AT_SESSION_CLOSE"]));
    expect(replay.nextTimerTime()).toBe(FILL + 0.1);
    expect(replay.result(FILL)).toEqual(before);
  });

  it("returns fully detached snapshots including plan, entry result, ledger orders, and event arrays", () => {
    const replay = createPaeExecutionReplay(fixture()); fill(replay);
    const original = replay.result(FILL), changed = replay.result(FILL);
    changed.fills[0].quantity = 999; changed.events[0].type = "changed";
    changed.breaches.push("changed"); changed.quoteRejections.push({ quoteIndex: 99, reason: "changed" });
    changed.plan!.quantity = 999; changed.entryResult!.plan!.stop = "1";
    changed.ledger!.orders[0].quantity = 999; changed.portfolioDelta!.cash = "1";
    expect(replay.result(FILL)).toEqual(original);
  });

  it("reconciles only a pending unfilled IOC cancellation and prevents any future fill", () => {
    const replay = createPaeExecutionReplay(fixture()); replay.cancelEntry(DECISION, "ACCOUNT_EMERGENCY");
    const cancelled = replay.result(DECISION);
    expect(cancelled).toMatchObject({ status: "UNFILLED", reason: "ACCOUNT_EMERGENCY", cancelledEntryQuantity: 62,
      ledger: { cashReserved: "0" }, portfolioDelta: { openPositions: 0, plannedRisk: "0" } });
    expect(replay.nextTimerTime()).toBeNull();
    replay.cancelEntry(DECISION, "SECOND"); replay.quote(quote(FILL), 0); replay.phase(DEADLINE, "AFTER_QUOTES");
    expect(replay.result(DEADLINE).fills).toEqual([]);
    expect(replay.result(DEADLINE).events).toEqual(cancelled.events);
    const filled = createPaeExecutionReplay(fixture()); fill(filled); const before = filled.result(FILL);
    filled.cancelEntry(FILL, "TOO_LATE"); expect(filled.result(FILL)).toEqual(before);
  });

  it("coordinates a zero-latency external exit with unused fresh liquidity and retains one OCO owner", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    const replay = createPaeExecutionReplay(input); fill(replay);
    replay.requestExit("RISK_LIMIT", FILL);
    expect(replay.result(FILL)).toMatchObject({ status: "CLOSED", fills: [{ side: "BUY" }, { reason: "RISK_LIMIT", quantity: 62, price: "100.18" }] });
    expect(replay.nextTimerTime()).toBeNull();
    const partial = createPaeExecutionReplay(input); fill(partial);
    partial.phase(FILL + 1, "BEFORE_QUOTES"); partial.quote(quote(FILL + 1, "100.7", "100.71", 10), 1);
    partial.requestExit("RISK_LIMIT", FILL + 1); partial.requestExit("SESSION_CLOSE", FILL + 1);
    expect(partial.result(FILL + 1)).toMatchObject({ status: "EXIT_PENDING", ledger: { positionQuantity: 52 }, fills: [{ side: "BUY" }, { reason: "TARGET" }] });
    partial.quote(quote(FILL + 2), 2);
    expect(partial.result(FILL + 2).fills[2]).toMatchObject({ reason: "RISK_LIMIT", quantity: 52 });
    expect(partial.result(FILL + 2).events.filter(e => e.type === "EXIT_REQUESTED")).toHaveLength(1);
  });

  it("can use a still-fresh latest bid for an external zero-latency request between quote receipts", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    const replay = createPaeExecutionReplay(input); fill(replay);
    replay.requestExit("RISK_LIMIT", FILL + 0.5);
    expect(replay.result(FILL + 0.5)).toMatchObject({ status: "CLOSED", fills: [{ side: "BUY" }, { reason: "RISK_LIMIT", time: FILL + 0.5, price: "100.18" }] });
    expect(replay.nextTimerTime()).toBeNull();
    const delayed = createPaeExecutionReplay(fixture()); fill(delayed);
    delayed.requestExit("RISK_LIMIT", FILL + 0.5);
    delayed.phase(FILL + 0.8, "AFTER_QUOTES"); delayed.requestExit("SESSION_CLOSE", FILL + 0.8);
    expect(delayed.result(FILL + 0.8)).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }] });
  });

  it("honors external exit latency and freshness without scheduling a fabricated ready-time fill", () => {
    const replay = createPaeExecutionReplay(fixture()); fill(replay); replay.requestExit("RISK_LIMIT", FILL);
    expect(replay.result(FILL).status).toBe("EXIT_PENDING");
    replay.quote(quote(FILL + 0.1), 1); expect(replay.result(FILL + 0.1).fills).toHaveLength(1);
    replay.quote(quote(FILL + 0.3), 2); expect(replay.result(FILL + 0.3).fills[1].reason).toBe("RISK_LIMIT");
    const input = fixture(); input.options.exitLatencySeconds = 0;
    const stale = createPaeExecutionReplay(input); fill(stale); stale.requestExit("RISK_LIMIT", FILL + 2);
    expect(stale.result(FILL + 2)).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }], ledger: { markStale: true } });
  });

  it("suppresses only local marked account policies in external-account mode", () => {
    const input = fixture(); input.entry.portfolio.dayPnl = "-69"; input.entry.portfolio.equityHighWater = "7350";
    input.options.protectionLatencySeconds = 1.9;
    const local = createPaeExecutionReplay(input), external = createPaeExecutionReplay(input, { accountRiskManagedExternally: true });
    for (const replay of [local, external]) { fill(replay); replay.quote(quote(FILL + 1, "99.5", "99.51"), 1); }
    expect(local.result(FILL + 1)).toMatchObject({ status: "EXIT_PENDING", breaches: expect.arrayContaining(["MARKED_DRAWDOWN_SUSPENSION", "DAILY_EMERGENCY_LOSS_LIMIT"]) });
    expect(external.result(FILL + 1)).toMatchObject({ status: "OPEN", breaches: [], ledger: { positionQuantity: 62 } });
    external.phase(FILL + 1.9, "BEFORE_QUOTES"); external.quote(quote(FILL + 2, "99", "99.01"), 2);
    external.quote(quote(FILL + 3, "98", "98.01"), 3);
    expect(external.result(FILL + 3).fills[1].reason).toBe("STOP");
  });

  it("validates monotone call times, quote receipts and update identity, preserving exposure on corruption", () => {
    const replay = createPaeExecutionReplay(fixture()); fill(replay);
    for (const time of [NaN, Infinity, -1, FILL - 1]) {
      expect(() => replay.phase(time, "BEFORE_QUOTES")).toThrow();
      expect(() => replay.requestExit("RISK_LIMIT", time)).toThrow();
      expect(() => replay.cancelEntry(time, "cancel")).toThrow();
      expect(() => replay.result(time)).toThrow();
    }
    replay.quote(quote(FILL - 0.1), 1);
    expect(replay.result(FILL)).toMatchObject({ status: "DATA_ERROR", reason: "OUT_OF_ORDER_QUOTES", ledger: { positionQuantity: 62 } });
    expect(replay.nextTimerTime()).toBeNull();
    replay.phase(DEADLINE, "AFTER_QUOTES"); expect(replay.result(DEADLINE).fills).toHaveLength(1);
    const conflict = createPaeExecutionReplay(fixture()); fill(conflict);
    conflict.quote({ ...quote(FILL + 1), updateId: quote(FILL).updateId }, 1);
    expect(conflict.result(FILL + 1)).toMatchObject({ status: "DATA_ERROR", reason: "CONFLICTING_UPDATE_ID", fills: [{ side: "BUY" }] });
  });

  it("keeps a pending rejected ACK relevant even after a coordinated external exit", () => {
    const input = fixture(); input.options.protectionOutcome = "REJECTED"; input.options.protectionLatencySeconds = 3;
    const replay = createPaeExecutionReplay(input); fill(replay); replay.requestExit("RISK_LIMIT", FILL);
    expect(replay.nextTimerTime()).toBe(FILL + 2);
    replay.phase(FILL + 2, "AFTER_QUOTES");
    expect(replay.result(FILL + 2).breaches).toContain("PROTECTION_DEADLINE");
    expect(replay.nextTimerTime()).toBe(FILL + 3);
    replay.phase(FILL + 3, "BEFORE_QUOTES");
    expect(replay.result(FILL + 3).breaches).toContain("PROTECTION_REJECTED");
    expect(replay.nextTimerTime()).toBeNull();
  });

  it("preserves receipt-order error precedence over payload corruption in the wrapper", () => {
    const input = fixture();
    const raw = { ...input, quotes: [quote(FILL), { ...quote(FILL - 0.1), bid: "bad" }] };
    expect(simulatePaeExecution(raw)).toMatchObject({ status: "DATA_ERROR", reason: "OUT_OF_ORDER_QUOTES", fills: [{ side: "BUY" }] });
  });

  it("does not mutate the execution clock on invalid phase, exit reason, or cancellation reason", () => {
    const replay = createPaeExecutionReplay(fixture());
    expect(() => replay.phase(FILL, "INVALID" as "BEFORE_QUOTES")).toThrow();
    expect(() => replay.requestExit("INVALID" as "RISK_LIMIT", FILL)).toThrow();
    expect(() => replay.cancelEntry(FILL, "")).toThrow();
    expect(replay.result(DECISION).status).toBe("WAITING_FOR_ENTRY");
  });

  it.each(["economics", "anomaly", "protection"] as const)("retains %s recovery in external-account mode", kind => {
    const input = fixture();
    if (kind === "economics") { input.entry.config.fees.buy.minimum = "0.5"; input.entry.config.fees.sell.minimum = "0.5"; }
    if (kind === "anomaly") input.options.entrySlippageTicks = 0;
    if (kind === "protection") input.options.protectionOutcome = "REJECTED";
    const replay = createPaeExecutionReplay(input, { accountRiskManagedExternally: true });
    replay.phase(FILL, "BEFORE_QUOTES");
    replay.quote(kind === "economics" ? quote(FILL, "100.19", "100.20", 1) : kind === "anomaly" ? quote(FILL, "99", "99.01") : quote(FILL), 0);
    replay.phase(FILL + 1, "BEFORE_QUOTES"); replay.quote(quote(FILL + 1), 1);
    expect(replay.result(FILL + 1).fills[1].reason).toBe(kind === "protection" ? "PROTECTION_FAILURE" : "RECOVERY");
    expect(replay.result(FILL + 1).breaches).toContain(kind === "protection" ? "PROTECTION_REJECTED" : kind === "anomaly" ? "ENTRY_AT_OR_BELOW_STOP" : "FILLED_ECONOMICS_FAILED");
  });

  it("ignores satisfied timers and processes earlier timers before same-time ACK only", () => {
    const input = fixture(); input.options.protectionLatencySeconds = 2;
    const replay = createPaeExecutionReplay(input); fill(replay);
    expect(replay.nextTimerTime()).toBe(FILL + 2);
    replay.phase(FILL + 2, "BEFORE_QUOTES");
    expect(replay.result(FILL + 2).protectionActive).toBe(true);
    expect(replay.nextTimerTime()).toBe(DEADLINE);
    replay.phase(FILL + 2, "AFTER_QUOTES");
    expect(replay.result(FILL + 2).breaches).not.toContain("PROTECTION_DEADLINE");
    replay.phase(DEADLINE, "BEFORE_QUOTES");
    expect(replay.result(DEADLINE).status).toBe("OPEN");
    replay.phase(DEADLINE, "AFTER_QUOTES");
    expect(replay.result(DEADLINE)).toMatchObject({ status: "EXIT_PENDING", events: expect.arrayContaining([expect.objectContaining({ reason: "TIME", time: DEADLINE })]) });
    expect(replay.nextTimerTime()).toBeNull();
    const earlier = createPaeExecutionReplay(fixture()); fill(earlier);
    earlier.phase(FILL + 0.2, "BEFORE_QUOTES");
    expect(earlier.result(FILL + 0.2).protectionActive).toBe(true);
  });

  it("allows the first usable IOC quote exactly at timeout before cancelling the remainder", () => {
    const input = fixture(); const replay = createPaeExecutionReplay(input);
    const timeout = DECISION + 0.2 + 2;
    replay.phase(timeout, "BEFORE_QUOTES"); replay.quote(quote(timeout, "100.19", "100.20", 10), 17);
    replay.phase(timeout, "AFTER_QUOTES");
    expect(replay.result(timeout)).toMatchObject({ status: "OPEN", cancelledEntryQuantity: 52, ledger: { entryQuantity: 10 } });
    replay.quote(quote(timeout + 0.1), 18);
    expect(replay.result(timeout + 0.1).fills).toHaveLength(1);
  });

  it("preserves the wrapper's ready-event constraint for scheduled zero-latency time exits", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    input.quotes = [quote(FILL), quote(DEADLINE - 0.5, "100.3", "100.31")]; input.asOf = DEADLINE;
    expect(simulatePaeExecution(input)).toMatchObject({ status: "EXIT_PENDING", fills: [{ side: "BUY" }],
      events: expect.arrayContaining([expect.objectContaining({ reason: "TIME", time: DEADLINE })]) });
    input.quotes = [...input.quotes, quote(DEADLINE, "100.3", "100.31")];
    expect(simulatePaeExecution(input)).toMatchObject({ status: "CLOSED", fills: [{ side: "BUY" }, { reason: "TIME", time: DEADLINE }] });
  });

  it("does not refill repeated polls or oversell a partial externally coordinated exit", () => {
    const input = fixture(); input.options.exitLatencySeconds = 0;
    input.entry.config.fees.sell.minimum = "0.5";
    const replay = createPaeExecutionReplay(input); fill(replay);
    const first = quote(FILL + 1, "100.3", "100.31", 10);
    replay.phase(FILL + 1, "BEFORE_QUOTES"); replay.quote(first, 1); replay.requestExit("RISK_LIMIT", FILL + 1);
    replay.quote({ ...first, receivedTime: FILL + 1.1 }, 2); replay.requestExit("STOP", FILL + 1.1);
    expect(replay.result(FILL + 1.1).ledger?.positionQuantity).toBe(52);
    replay.quote(quote(FILL + 2, "100.3", "100.31", 1000), 3);
    const result = replay.result(FILL + 2);
    expect(result.fills.slice(1).map(f => [f.reason, f.quantity, f.feeDelta])).toEqual([["RISK_LIMIT", 10, "0.5"], ["RISK_LIMIT", 52, "0"]]);
    expect(result.ledger).toMatchObject({ positionQuantity: 0, entryQuantity: 62, frozenRisk: "17.86", feesPaid: "0.5" });
    expect(replay.nextTimerTime()).toBeNull();
  });

  it.each([
    [{ marketState: "HALTED" }, "HALTED"], [{ bid: "100.22" }, "CROSSED_QUOTE"],
    [{ clockOffsetMs: 251 }, "CLOCK_NOT_SYNCHRONIZED"], [{ eventTime: FILL - 2 }, "STALE_QUOTE"],
  ])("records unusable payloads without consuming liquidity: %j", (patch, reason) => {
    const replay = createPaeExecutionReplay(fixture());
    replay.quote({ ...quote(FILL), ...patch }, 42);
    expect(replay.result(FILL)).toMatchObject({ status: "WAITING_FOR_ENTRY", fills: [], quoteRejections: [{ quoteIndex: 42, reason }] });
    replay.quote(quote(FILL + 0.1), 43);
    expect(replay.result(FILL + 0.1).fills).toHaveLength(1);
  });

  it.each([null, {}, { receivedTime: FILL + 1 }, { ...quote(FILL + 1), bidSize: -1 }])("stops on malformed incremental quotes while preserving prior exposure: %j", raw => {
    const replay = createPaeExecutionReplay(fixture()); fill(replay); replay.quote(raw, 3);
    expect(replay.result(FILL + 1)).toMatchObject({ status: "DATA_ERROR", reason: "INVALID_QUOTE_ROW", fills: [{ side: "BUY" }], ledger: { positionQuantity: 62 } });
    replay.requestExit("RISK_LIMIT", FILL + 1); replay.cancelEntry(FILL + 1, "cancel"); replay.quote(quote(FILL + 2), 4);
    expect(replay.nextTimerTime()).toBeNull();
    expect(replay.result(FILL + 2).fills).toHaveLength(1);
  });

  it("preserves wrapper causal filtering and unclassifiable-row/batch error timing", () => {
    const input = fixture(); const before = simulatePaeExecution(input);
    expect(simulatePaeExecution({ ...input, quotes: [{ receivedTime: DECISION - 1 }, ...input.quotes,
      { receivedTime: FILL + 100, symbol: 123 }, { symbol: "OTHER" }] })).toEqual(before);
    expect(simulatePaeExecution({ ...input, quotes: [...input.quotes, {}] })).toMatchObject({ status: "DATA_ERROR", ledger: { positionQuantity: 62 }, fills: [{ side: "BUY" }] });
    expect(simulatePaeExecution({ ...input, quotes: [quote(FILL), { receivedTime: FILL }] })).toMatchObject({ status: "DATA_ERROR", ledger: { positionQuantity: 0 }, fills: [] });
  });

  it("exposes no timers or economic state for invalid and unplanned envelopes", () => {
    const unplanned = fixture(); unplanned.entry.portfolio.killSwitchActive = true;
    for (const [raw, status] of [[null, "INVALID_INPUT"], [unplanned, "NOT_PLANNED"]] as const) {
      const replay = createPaeExecutionReplay(raw);
      expect(replay.nextTimerTime()).toBeNull();
      replay.phase(FILL, "AFTER_QUOTES"); replay.quote(quote(FILL), 0); replay.cancelEntry(FILL, "cancel"); replay.requestExit("RISK_LIMIT", FILL);
      expect(replay.result(FILL)).toMatchObject({ status, ledger: null, fills: [], attemptConsumed: false });
    }
  });
});
