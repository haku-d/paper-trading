import { describe, expect, it } from "vitest";
import { replayPaeResearch } from "../pae-research";
import { RESEARCH_OPEN, RESEARCH_SIGNAL, researchFixture, researchQuote } from "./pae-research-fixtures";

describe("historical PAE independent event study", () => {
  it("derives base/signal from history and replays quote admission and execution end to end", () => {
    const report = replayPaeResearch(researchFixture());
    expect(report).toMatchObject({ status: "PROVISIONAL_INDEPENDENT_EVENT_STUDY", executionAuthorized: false, promotionEligible: false, portfolioReplayCompleted: false, controlsCompleted: false, finalTestEvaluated: false });
    expect(report.sessions[0]).toMatchObject({ stage: "EXECUTION", audit: { fullSessionObserved: true }, signal: { status: "SIGNAL_SELECTED", signal: { barEndTime: RESEARCH_SIGNAL } },
      execution: { status: "CLOSED", ledger: { entryQuantity: 63, realizedPnl: "18.27" } } });
    expect(report.summary).toMatchObject({ sessions: 1, plannedEntries: 1, executedTrades: 1, completedTrades: 1, completedNetPnl: "18.27" });
  });
  it("runs the delayed detector identically for an immediate-qualified base", () => {
    const input = researchFixture(); const immediate = replayPaeResearch(input); input.candidate.mode = "DELAYED";
    expect(replayPaeResearch(input).sessions[0].execution?.fills).toEqual(immediate.sessions[0].execution?.fills);
  });
  it("keeps fees explicit and supports nonzero minimum tickets", () => {
    const input = researchFixture(); input.config.fees.buy.minimum = "0.1"; input.config.fees.sell.minimum = "0.1";
    expect(replayPaeResearch(input).summary.completedNetPnl).toBe("18.07");
    expect(() => replayPaeResearch({ ...input, config: { policy: input.config.policy } })).toThrow();
  });
  it("records missing quote coverage and no-signal sessions rather than fabricating trades", () => {
    const input = researchFixture(); input.markets = [];
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "MARKET_DATA_MISSING", execution: null, entry: null });
    input.history.sessions[0].bars[12].low = 98.8;
    expect(replayPaeResearch(input)).toMatchObject({ sessions: [{ stage: "NO_SIGNAL" }], summary: { sessions: 1, executedTrades: 0 } });
  });
  it("does not chase the first valid but economically rejected quote", () => {
    const input = researchFixture(); input.markets[0].quotes[0] = researchQuote(RESEARCH_SIGNAL + 1.1, "98.89", "98.90");
    const result = replayPaeResearch(input).sessions[0];
    expect(result).toMatchObject({ stage: "ADMISSION", entry: { status: "REJECTED", reason: "ENTRY_ABOVE_CEILING" }, execution: null });
  });
  it("skips halted admission snapshots, then takes the first regular quote", () => {
    const input = researchFixture(); input.markets[0].quotes[0].marketState = "HALTED";
    expect(replayPaeResearch(input).sessions[0].entry?.plan?.decisionTime).toBe(RESEARCH_SIGNAL + 2);
  });
  it("retains simulated fills if a later observed quote is malformed", () => {
    const input = researchFixture(); input.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2), researchQuote(RESEARCH_SIGNAL + 3)];
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes, { receivedTime: RESEARCH_SIGNAL + 4, symbol: "TEST", bid: "bad" }] }] };
    expect(replayPaeResearch(raw).sessions[0].execution).toMatchObject({ status: "DATA_ERROR", ledger: { entryQuantity: 63, positionQuantity: 63 }, fills: [{ side: "BUY" }] });
  });
  it("defers unavailable future quote payloads before validating them", () => {
    const input = researchFixture(); input.asOf = RESEARCH_SIGNAL + 2.5;
    const prior = replayPaeResearch(input).sessions[0];
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes, { receivedTime: RESEARCH_SIGNAL + 100, bid: "bad" }] }] };
    expect(replayPaeResearch(raw).sessions[0]).toEqual(prior);
  });
  it("keeps an incomplete history/admission prefix pending", () => {
    const input = researchFixture(); input.asOf = RESEARCH_SIGNAL;
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "NO_SIGNAL", signal: { status: "WAITING_FOR_SIGNAL" } });
    input.asOf = RESEARCH_SIGNAL + 1; input.markets[0].quotes = [];
    expect(replayPaeResearch(input).sessions[0].entry?.status).toBe("WAITING_FOR_QUOTE");
  });
  it("withholds final outcomes and isolates development from validation data", () => {
    const input = researchFixture(); const prior = replayPaeResearch(input);
    const raw = { ...input, history: { ...input.history, sessions: [...input.history.sessions,
      { session: { sessionDate: "2026-04-02" }, bars: "withheld-validation-outcome" },
      { session: { sessionDate: "2026-05-02" }, bars: "withheld-final-outcome" }] } };
    expect(replayPaeResearch(raw)).toEqual(prior);
    expect(() => replayPaeResearch({ ...input, stage: "FINAL" })).toThrow();
  });
  it("requires chronologically ordered and preregistered split boundaries", () => {
    const input = researchFixture(); input.manifest.splits.validationStart = "2026-02-01";
    expect(() => replayPaeResearch(input)).toThrow();
    const late = researchFixture(); late.manifest.registeredAt = RESEARCH_OPEN;
    expect(() => replayPaeResearch(late)).toThrow();
  });
  it("requires explicit advance registration for nonstandard split durations", () => {
    const input = researchFixture(); const { durationExceptionId: _exception, ...splits } = input.manifest.splits;
    expect(() => replayPaeResearch({ ...input, manifest: { ...input.manifest, splits } })).toThrow();
  });
  it("keeps a terminal admission and fill before later same-receipt payload corruption", () => {
    const input = researchFixture(); input.execution.entryLatencySeconds = 0;
    input.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1)];
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes,
      { ...researchQuote(RESEARCH_SIGNAL + 1.1), updateId: "later-corrupt-update", eventTime: RESEARCH_SIGNAL + 1.15, bid: "bad" }] }] };
    expect(replayPaeResearch(raw).sessions[0]).toMatchObject({ stage: "EXECUTION", entry: { status: "PLANNED" },
      execution: { status: "DATA_ERROR", ledger: { entryQuantity: 63, positionQuantity: 63 }, fills: [{ side: "BUY" }] } });
  });
  it("retains identical fills when equal-time later-corrupt rows are permuted", () => {
    const input = researchFixture(); input.execution.entryLatencySeconds = 0;
    const first = { ...researchQuote(RESEARCH_SIGNAL + 1.1), updateId: "a-first" };
    const later = { ...first, updateId: "z-later", bid: "bad" };
    const run = (quotes: unknown[]) => replayPaeResearch({ ...input, markets: [{ ...input.markets[0], quotes }] });
    const expected = run([first, later]); const permuted = run([later, first]);
    expect(expected.summary).toMatchObject({ executedTrades: 1, unresolvedTrades: 1 });
    expect(permuted.sessions[0].execution).toEqual(expected.sessions[0].execution);
    expect(permuted.summary).toEqual(expected.summary);
  });
  it.each([null, {}, { version: "wrong" }])("rejects invalid envelopes: %j", raw => {
    expect(() => replayPaeResearch(raw)).toThrow();
  });
});
