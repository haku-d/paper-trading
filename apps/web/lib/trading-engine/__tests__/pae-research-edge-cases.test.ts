import { describe, expect, it } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import { replayPaeResearch } from "../pae-research";
import { PaeResearchInputSchema, PaeResearchHistoryRouteSchema } from "../pae-research-config";
import { preparePaeResearchAdmission } from "../pae-research-admission";
import type { PaeEntryInput } from "../pae-entry-contracts";
import { RESEARCH_OPEN, RESEARCH_SIGNAL, researchFixture, researchQuote } from "./pae-research-fixtures";


function opportunity(symbol: string, date = "2026-03-09") {
  const input = researchFixture();
  const open = Date.parse(`${date}T${date < "2026-03-08" ? "14" : "13"}:30:00Z`) / 1000;
  const shift = open - RESEARCH_OPEN;
  const row = input.history.sessions[0];
  row.session = { ...row.session, symbol, sessionDate: date, openTime: open, closeTime: open + 23400 };
  row.bars = row.bars.map(bar => ({ ...bar, time: bar.time + shift, receivedTime: bar.receivedTime + shift }));
  const market = input.markets[0];
  market.symbol = symbol; market.sessionDate = date;
  market.quotes = market.quotes.map(quote => ({ ...quote, symbol, eventTime: quote.eventTime + shift, receivedTime: quote.receivedTime + shift }));
  return { row, market };
}

function admissionInput(): PaeEntryInput {
  const input = researchFixture();
  const row = replayPaeResearch(input).sessions[0];
  expect(row.signal.signal).not.toBeNull();
  expect(row.baseDetection.base).not.toBeNull();
  return { session: row.session, mode: "IMMEDIATE", variant: "PAE-R", base: row.baseDetection.base!, signal: row.signal.signal!,
    quotes: [], asOf: input.asOf, config: { ...input.config, tickRule: input.markets[0].tickRule },
    portfolio: { accountId: input.accountId, availableTime: RESEARCH_SIGNAL + 1, currency: "CAD", sessionStartEquity: input.initialCash,
      markedEquity: input.initialCash, equityHighWater: input.initialCash, cashAvailable: input.initialCash, openRisk: "0", grossExposure: "0",
      dayPnl: "0", openAndPendingPositions: 0, symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false } };
}

const priorDates = ["2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12", "2026-02-13", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
  "2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
function breakoutFixture() {
  const input = researchFixture(); input.candidate.variant = "PAE-B";
  input.history.sessions[0].bars[12] = { ...input.history.sessions[0].bars[12], open: 98.8, high: 99.2, low: 98.8, close: 99.1, volume: 300 };
  const references = priorDates.map(date => {
    const { row } = opportunity("TEST", date);
    row.bars = row.bars.slice(12, 18).map(bar => ({ ...bar, volume: 200 }));
    return row;
  });
  input.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1, "99.09", "99.10"), researchQuote(RESEARCH_SIGNAL + 2, "99.09", "99.10"), researchQuote(RESEARCH_SIGNAL + 3, "99.60", "99.61")];
  return { ...input, history: { ...input.history, sessions: [...references, { ...input.history.sessions[0], priorSessionDates: [...priorDates] }] } };
}

describe("research independent opportunities and reproducibility", () => {
  it("resets capital for simultaneous opportunities exceeding shared portfolio capacity", () => {
    const input = researchFixture();
    const rows = ["A", "Z", "a"].map(symbol => opportunity(symbol));
    input.history.sessions = rows.map(item => item.row); input.markets = rows.map(item => item.market);
    const before = structuredClone(input);
    const report = replayPaeResearch(input);
    expect(report.sessions.map(row => row.execution?.ledger?.initialCash)).toEqual(["7000", "7000", "7000"]);
    expect(report.sessions.map(row => row.entry?.plan?.quantity)).toEqual([63, 63, 63]);
    const reserved = report.sessions.reduce((sum, row) => sum.plus(row.entry!.plan!.cashReservation), new Decimal("0"));
    expect(reserved.gt(input.initialCash)).toBe(true);
    expect(report.summary).toMatchObject({ executedTrades: 3, completedTrades: 3, completedNetPnl: "54.81" });
    expect(report).toMatchObject({ researchOnly: true, executionAuthorized: false, promotionEligible: false, portfolioReplayCompleted: false,
      controlsCompleted: false, finalTestEvaluated: false, status: "PROVISIONAL_INDEPENDENT_EVENT_STUDY" });
    expect(report.warnings).toContain("INDEPENDENT_CAPITAL_RESET_PER_OPPORTUNITY");
    expect(report.summary).not.toHaveProperty("equityCurve");
    expect(input).toEqual(before);
    expect(replayPaeResearch(input)).toEqual(report);
  });

  it("orders chronologically then by ASCII symbol, invariant to session and market permutations", () => {
    const input = researchFixture();
    const opportunities = [opportunity("a"), opportunity("Z"), opportunity("A", "2026-03-10"), opportunity("A")];
    input.history.sessions = opportunities.map(item => item.row); input.markets = opportunities.map(item => item.market);
    input.asOf = Date.parse("2026-03-11T00:00:00Z") / 1000;
    const expected = replayPaeResearch(input);
    expect(expected.sessions.map(row => [row.session.sessionDate, row.session.symbol])).toEqual([
      ["2026-03-09", "A"], ["2026-03-09", "Z"], ["2026-03-09", "a"], ["2026-03-10", "A"],
    ]);
    for (const order of [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]) {
      expect(replayPaeResearch({ ...input, history: { ...input.history, sessions: order.map(i => input.history.sessions[i]) },
        markets: [...input.markets].reverse() })).toEqual(expected);
    }
  });

  it("computes losing streaks in chronological ASCII order without sharing prior losses", () => {
    const input = researchFixture();
    const rows = [opportunity("a"), opportunity("Z"), opportunity("A")];
    for (const item of rows.slice(1)) {
      item.market.quotes[2] = { ...researchQuote(RESEARCH_SIGNAL + 3, "98.50", "98.51"), symbol: item.row.session.symbol };
      item.market.quotes.push({ ...researchQuote(RESEARCH_SIGNAL + 3.5, "98.50", "98.51"), symbol: item.row.session.symbol });
    }
    input.history.sessions = rows.map(item => item.row); input.markets = rows.map(item => item.market);
    const report = replayPaeResearch(input);
    expect(report.sessions.map(row => row.session.symbol)).toEqual(["A", "Z", "a"]);
    expect(report.sessions.map(row => row.entry?.plan?.quantity)).toEqual([63, 63, 63]);
    expect(report.summary).toMatchObject({ wins: 1, losses: 2, maxLosingStreak: 2, completedTrades: 3 });
    expect(replayPaeResearch({ ...input, history: { ...input.history, sessions: [...input.history.sessions].reverse() } })).toEqual(report);
  });

  it("detects a real breakout using 20 explicit prior-date slot references", () => {
    const input = breakoutFixture();
    const report = replayPaeResearch(input);
    const selected = report.sessions.find(row => row.session.sessionDate === "2026-03-09")!;
    expect(selected).toMatchObject({ stage: "EXECUTION", signal: { status: "SIGNAL_SELECTED", signal: { barEndTime: RESEARCH_SIGNAL,
      volumeBaseline: { status: "AVAILABLE", sampleCount: 20, meanVolume: 200, sessionDates: priorDates } } },
      execution: { status: "CLOSED", ledger: { positionQuantity: 0 } } });
    expect(selected.entry?.plan?.quantity).toBeGreaterThan(0);
    expect(replayPaeResearch({ ...input, history: { ...input.history, sessions: [...input.history.sessions].reverse() } })).toEqual(report);
  });

  it("cannot infer a missing calendar from 20 available history rows", () => {
    const input = breakoutFixture();
    const sessions = input.history.sessions.map(({ session, bars }) => ({ session, bars }));
    const row = replayPaeResearch({ ...input, history: { ...input.history, sessions } }).sessions.find(row => row.session.sessionDate === "2026-03-09")!;
    expect(row).toMatchObject({ stage: "NO_SIGNAL", entry: null, execution: null, signal: { signal: null } });
    expect(row.signal.evaluations[0].volumeBaseline?.reason).toBe("CALENDAR_UNAVAILABLE");
  });

  it.each([false, true])("accounts for explicit zero/nonzero fees (charged=%s)", charged => {
    const input = researchFixture();
    if (charged) { input.config.fees.buy.minimum = "0.1"; input.config.fees.sell.minimum = "0.1"; }
    const report = replayPaeResearch(input);
    expect(report.summary).toMatchObject({ completedFees: charged ? "0.2" : "0", completedNetPnl: charged ? "18.07" : "18.27" });
    expect(report.sessions[0].execution?.ledger?.feesPaid).toBe(report.summary.completedFees);
  });
});

describe("research causal admission and execution", () => {
  it("records missing market and no-pressure history without inventing execution", () => {
    const input = researchFixture(); input.markets = [];
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "MARKET_DATA_MISSING", reason: "QUOTE_STREAM_MISSING", entry: null, execution: null });
    input.history.sessions[0].bars = input.history.sessions[0].bars.map(bar => ({ ...bar, open: 100, high: 100, low: 100, close: 100 }));
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "NO_SIGNAL", reason: "BASE_UNAVAILABLE", execution: null });
  });

  it("retains a signal invalidation reason instead of reducing it to a generic no-signal", () => {
    const input = researchFixture(); input.history.sessions[0].bars[12].low = 98.4; input.history.sessions[0].bars[12].close = 98.5;
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "NO_SIGNAL", reason: "CLOSE_BELOW_BASE", execution: null });
  });

  it("expires at the exclusive five-second deadline without chasing later liquidity", () => {
    const input = researchFixture(); input.asOf = RESEARCH_SIGNAL + 4.999;
    input.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 5), researchQuote(RESEARCH_SIGNAL + 6)];
    expect(replayPaeResearch(input).sessions[0].entry?.status).toBe("WAITING_FOR_QUOTE");
    input.asOf = RESEARCH_SIGNAL + 5;
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "ADMISSION", reason: "ENTRY_DEADLINE", entry: { status: "EXPIRED" }, execution: null });
  });

  it("does not chase an economically rejected first valid quote", () => {
    const input = researchFixture(); input.markets[0].quotes[0] = researchQuote(RESEARCH_SIGNAL + 1.1, "98.89", "98.90");
    expect(replayPaeResearch(input).sessions[0]).toMatchObject({ stage: "ADMISSION", entry: { status: "REJECTED", reason: "ENTRY_ABOVE_CEILING" }, execution: null });
  });

  it.each([
    { bid: "0", reason: "INVALID_QUOTE_PRICE" }, { bid: "98.71", reason: "CROSSED_QUOTE" },
    { bid: "98.70", reason: "UNCONFIRMED_LOCKED_QUOTE" }, { eventTime: RESEARCH_SIGNAL, reason: "BEFORE_SIGNAL" },
    { clockOffsetMs: 251, reason: "CLOCK_NOT_SYNCHRONIZED" },
  ])("skips an invalid $reason snapshot before admitting a later valid quote", ({ reason, ...patch }) => {
    const input = researchFixture(); Object.assign(input.markets[0].quotes[0], patch);
    const row = replayPaeResearch(input).sessions[0];
    expect(row.entry?.quoteRejections).toContainEqual({ quoteIndex: 0, reason });
    expect(row.entry?.plan?.decisionTime).toBe(RESEARCH_SIGNAL + 2);
  });

  it.each([{}, { receivedTime: "bad" }, { receivedTime: RESEARCH_SIGNAL + 1.1, bid: "bad" }])("fails closed for malformed available admission rows: %j", bad => {
    const input = researchFixture();
    const row = replayPaeResearch({ ...input, markets: [{ ...input.markets[0], quotes: [bad, ...input.markets[0].quotes] }] }).sessions[0];
    expect(row).toMatchObject({ stage: "ADMISSION_DATA_ERROR", reason: "INVALID_ADMISSION_QUOTE_ROW", entry: null, execution: null });
  });

  it("retains partial IOC exposure without filling the cancelled remainder from later quotes", () => {
    const input = researchFixture(); input.asOf = RESEARCH_SIGNAL + 3;
    input.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2, "98.69", "98.70", 3), researchQuote(RESEARCH_SIGNAL + 3)];
    const report = replayPaeResearch(input); const execution = report.sessions[0].execution!;
    expect(execution).toMatchObject({ cancelledEntryQuantity: 60, ledger: { entryQuantity: 3, positionQuantity: 3 } });
    expect(execution.fills.filter(fill => fill.side === "BUY")).toHaveLength(1);
    expect(report.summary).toMatchObject({ partialEntries: 1, unresolvedTrades: 1, completedTrades: 0, completedNetPnl: "0" });
  });

  it("recovers a protection failure using real later bid liquidity", () => {
    const input = researchFixture(); input.execution.protectionOutcome = "REJECTED";
    const report = replayPaeResearch(input); const execution = report.sessions[0].execution!;
    expect(execution).toMatchObject({ status: "CLOSED", ledger: { entryQuantity: 63, positionQuantity: 0 } });
    expect(execution.breaches).toContain("PROTECTION_REJECTED");
    expect(execution.fills[1]).toMatchObject({ side: "SELL", reason: "PROTECTION_FAILURE" });
    expect(report.summary).toMatchObject({ completedTrades: 1, breachedTrades: 1, unresolvedTrades: 0 });
  });

  it("retains a completed stop loss and fees after a later data error", () => {
    const input = researchFixture(); input.config.fees.buy.minimum = "0.1"; input.config.fees.sell.minimum = "0.1";
    input.markets[0].quotes[2] = researchQuote(RESEARCH_SIGNAL + 3, "98.50", "98.51");
    input.markets[0].quotes.push(researchQuote(RESEARCH_SIGNAL + 3.5, "98.50", "98.51"));
    const clean = replayPaeResearch(input);
    expect(clean.summary.losses).toBe(1);
    const report = replayPaeResearch({ ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes, { receivedTime: RESEARCH_SIGNAL + 4, symbol: "TEST", bid: "bad" }] }] });
    expect(report.sessions[0].execution).toMatchObject({ status: "DATA_ERROR", ledger: { positionQuantity: 0 } });
    expect(report.sessions[0].execution?.fills).toEqual(clean.sessions[0].execution?.fills);
    expect(report.summary).toMatchObject({ completedTrades: 1, losses: 1, unresolvedTrades: 0, dataLimitedSessions: 1,
      completedNetPnl: clean.summary.completedNetPnl, completedFees: "0.2" });
  });
});

describe("admission deterministic quote batches and workload", () => {
  it("ignores unavailable, pre-decision, other-symbol and halted quotes", () => {
    const entry = admissionInput(); const quote = researchQuote(RESEARCH_SIGNAL + 2);
    const result = preparePaeResearchAdmission(entry, [
      { receivedTime: entry.asOf + 1, bid: "invalid-future" }, { receivedTime: RESEARCH_SIGNAL, bid: "invalid-past" },
      { ...researchQuote(RESEARCH_SIGNAL + 1.1), symbol: "OTHER" }, { ...researchQuote(RESEARCH_SIGNAL + 1.2), marketState: "HALTED" }, quote,
    ]);
    expect(result.dataError).toBeNull(); expect(result.result?.plan?.decisionTime).toBe(quote.receivedTime);
    expect(result.entryInput.quotes).toHaveLength(1);
  });

  it("rejects decreasing receipt order while all preceding quotes are nonterminal", () => {
    const entry = admissionInput();
    const rows = [2, 1.5].map(offset => ({ ...researchQuote(RESEARCH_SIGNAL + offset), eventTime: RESEARCH_SIGNAL }));
    expect(preparePaeResearchAdmission(entry, rows)).toMatchObject({ dataError: "OUT_OF_ORDER_ADMISSION_QUOTES", result: null });
  });

  it("orders same-receipt batches by event time then ASCII update ID, independent of permutations", () => {
    const entry = admissionInput(); const time = RESEARCH_SIGNAL + 2;
    const first = { ...researchQuote(time, "98.89", "98.90"), eventTime: time - 0.1, updateId: "Z" };
    const second = { ...researchQuote(time), eventTime: time - 0.1, updateId: "a" };
    const third = { ...researchQuote(time), updateId: "A" };
    for (const rows of [[first, second, third], [third, second, first], [second, first, third]]) {
      expect(preparePaeResearchAdmission(entry, rows)).toMatchObject({ dataError: null, result: { status: "REJECTED", reason: "ENTRY_ABOVE_CEILING" } });
    }
  });

  it("keeps exact same-source ties stable and stops before corrupt later receipt batches", () => {
    const entry = admissionInput(); const quote = researchQuote(RESEARCH_SIGNAL + 1.1);
    const result = preparePaeResearchAdmission(entry, [quote, { ...quote }, { receivedTime: RESEARCH_SIGNAL + 2, bid: "bad" }, {}]);
    expect(result).toMatchObject({ dataError: null, result: { status: "PLANNED" } });
    expect(result.entryInput.quotes).toHaveLength(1);
  });

  it("does not admit a valid row from a corrupt same-receipt batch", () => {
    const entry = admissionInput(); const quote = researchQuote(RESEARCH_SIGNAL + 1.1);
    expect(preparePaeResearchAdmission(entry, [quote, { receivedTime: quote.receivedTime, bid: "bad" }])).toMatchObject({ dataError: "INVALID_ADMISSION_QUOTE_ROW", result: null });
  });

  it("permits exactly 1000 nonterminal quote checks but fails closed on the 1001st", () => {
    const entry = admissionInput(); entry.asOf = RESEARCH_SIGNAL + 4;
    const rows = Array.from({ length: 1001 }, (_, index) => ({ ...researchQuote(RESEARCH_SIGNAL + 2), eventTime: RESEARCH_SIGNAL, updateId: `stale-${index.toString().padStart(4, "0")}` }));
    expect(preparePaeResearchAdmission(entry, rows.slice(0, 1000))).toMatchObject({ dataError: null, result: { status: "WAITING_FOR_QUOTE" } });
    expect(preparePaeResearchAdmission(entry, rows)).toMatchObject({ dataError: "ADMISSION_WORKLOAD_LIMIT", result: null });
  }, 15000);
});

describe("research stage withholding and split horizons", () => {
  it.each(["DEVELOPMENT", "VALIDATION"])("withholds malformed final outcomes during %s", stage => {
    const input = researchFixture(); input.stage = stage;
    const baseline = replayPaeResearch(input);
    const report = replayPaeResearch({ ...input, history: { ...input.history, sessions: [...input.history.sessions,
      { session: { sessionDate: "2026-05-01" }, bars: "secret-final" }, { session: { sessionDate: "2026-06-01" }, bars: null }] } });
    expect(report).toEqual(baseline); expect(report.finalTestEvaluated).toBe(false);
  });

  it("requires valid routing dates even for withheld rows, but not their outcome payloads", () => {
    const input = researchFixture();
    for (const row of [{}, { session: {} }, { session: { sessionDate: "2026-02-30" } }]) {
      expect(() => replayPaeResearch({ ...input, history: { ...input.history, sessions: [...input.history.sessions, row] } })).toThrow("Invalid PAE research history routing");
    }
    expect(PaeResearchHistoryRouteSchema.safeParse({ session: { sessionDate: "2028-02-29" }, bars: "withheld" }).success).toBe(true);
  });

  it("returns an empty provisional report when all history is withheld without adapting its source", () => {
    const input = researchFixture();
    const report = replayPaeResearch({ ...input, history: { ...input.history, source: null, sessions: [{ session: { sessionDate: "2026-05-01" }, bars: "secret" }] } });
    expect(report).toMatchObject({ historySource: null, sessions: [], summary: { sessions: 0, completedTrades: 0, completedNetPnl: "0" } });
    expect(report.warnings).toContain("NO_HISTORY_BEFORE_EVALUATION_END");
  });

  it("emits only validation opportunities while retaining earlier history as reference input", () => {
    const input = researchFixture(); input.stage = "VALIDATION";
    const validation = opportunity("VALIDATION", "2026-04-02");
    input.history.sessions.push(validation.row); input.markets.push(validation.market);
    input.asOf = Date.parse("2026-04-03T00:00:00Z") / 1000;
    const report = replayPaeResearch(input);
    expect(report.sessions.map(row => row.session.symbol)).toEqual(["VALIDATION"]);
    expect(report.summary).toMatchObject({ sessions: 1, executedTrades: 1, completedNetPnl: "18.27", bySymbol: [{ symbol: "VALIDATION", completedTrades: 1, netPnl: "18.27" }] });
  });

  it.each([
    { stage: "DEVELOPMENT", date: "2026-03-09", endDate: "2026-04-01" },
    { stage: "VALIDATION", date: "2026-04-30", endDate: "2026-05-01" },
  ])("caps $stage at its split boundary without flattening unresolved exposure", ({ stage, date, endDate }) => {
    const input = researchFixture(); input.stage = stage;
    const { row, market } = opportunity("TEST", date);
    input.history.sessions = [row]; input.markets = [market];
    input.asOf = row.session.openTime + 3902.5;
    input.markets[0].quotes = input.markets[0].quotes.slice(0, 2);
    const prefix = replayPaeResearch(input);
    expect(prefix.sessions[0]).toMatchObject({ asOf: input.asOf, execution: { ledger: { positionQuantity: 63 } } });
    const cutoff = Date.parse(`${endDate}T00:00:00Z`) / 1000 - 0.001;
    input.asOf = cutoff + 10000;
    const capped = replayPaeResearch(input);
    expect(capped.sessions[0]).toMatchObject({ asOf: cutoff, execution: { ledger: { positionQuantity: 63 } } });
    expect(capped.summary).toMatchObject({ unresolvedTrades: 1, completedTrades: 0, completedNetPnl: "0" });
    expect(replayPaeResearch({ ...input, asOf: cutoff })).toEqual(capped);
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes, { receivedTime: cutoff + 0.001, bid: "withheld" }] }] };
    expect(replayPaeResearch(raw)).toEqual(capped);
  });

  it("reports measured latency without the unmeasured-latency warning", () => {
    const input = researchFixture(); input.manifest.latencyEvidence = "MEASURED";
    expect(replayPaeResearch(input).warnings).not.toContain("UNMEASURED_EXECUTION_LATENCY");
  });
});

describe("research schema and bounded workloads", () => {
  it.each(["", "0", "0.000000000000", "-1", "+1", "1e3", "NaN", "Infinity", " 1", "1\n", "1000000000000000000", "1.0000000000001", null, 7000])("rejects invalid initial cash without Decimal exceptions: %j", initialCash => {
    expect(() => PaeResearchInputSchema.safeParse({ ...researchFixture(), initialCash })).not.toThrow();
    expect(PaeResearchInputSchema.safeParse({ ...researchFixture(), initialCash }).success).toBe(false);
  });

  it.each(["0.000000000001", "999999999999999999.999999999999"])("accepts money at exact precision bounds: %s", initialCash => {
    expect(PaeResearchInputSchema.safeParse({ ...researchFixture(), initialCash }).success).toBe(true);
  });

  it.each(["2026-02-30", "2026-02-29", "2026-13-01", "2026-00-01", "2026-04-31", "not-a-date", "2026-3-01"])("rejects invalid split dates without date-conversion exceptions: %s", date => {
    const input = researchFixture(); input.manifest.splits.developmentStart = date;
    expect(() => PaeResearchInputSchema.safeParse(input)).not.toThrow();
    expect(PaeResearchInputSchema.safeParse(input).success).toBe(false);
  });

  it("accepts standard 12/6/6-month splits without an exception and rejects each shortened interval", () => {
    const input = researchFixture();
    const splits = { developmentStart: "2026-03-01", validationStart: "2027-03-01", finalStart: "2027-09-01", finalEndExclusive: "2028-03-01" };
    const standard = { ...input, manifest: { ...input.manifest, splits } };
    expect(PaeResearchInputSchema.safeParse(standard).success).toBe(true);
    expect(replayPaeResearch(standard).sessions).toHaveLength(1);
    for (const patch of [{ validationStart: "2027-02-01" }, { finalStart: "2027-08-01" }, { finalEndExclusive: "2028-02-01" }]) {
      expect(PaeResearchInputSchema.safeParse({ ...standard, manifest: { ...standard.manifest, splits: { ...splits, ...patch } } }).success).toBe(false);
    }
    const { durationExceptionId: _exception, ...short } = input.manifest.splits;
    expect(PaeResearchInputSchema.safeParse({ ...input, manifest: { ...input.manifest, splits: short } }).success).toBe(false);
  });

  it("rejects equal or descending splits even with duration registration evidence", () => {
    const input = researchFixture();
    for (const validationStart of ["2026-03-01", "2026-02-01"]) {
      expect(PaeResearchInputSchema.safeParse({ ...input, manifest: { ...input.manifest, splits: { ...input.manifest.splits, validationStart } } }).success).toBe(false);
    }
  });

  it("enforces strict advance registration at the development midnight boundary", () => {
    const input = researchFixture(); const start = Date.parse("2026-03-01T00:00:00Z") / 1000;
    expect(PaeResearchInputSchema.safeParse({ ...input, manifest: { ...input.manifest, registeredAt: start - 0.001 } }).success).toBe(true);
    expect(PaeResearchInputSchema.safeParse({ ...input, manifest: { ...input.manifest, registeredAt: start } }).success).toBe(false);
  });

  it.each(["FINAL", "FINAL_TEST", "development", null])("cannot request a final or unsupported stage: %j", stage => {
    expect(() => replayPaeResearch({ ...researchFixture(), stage })).toThrow("Invalid PAE research input");
  });

  it("defaults the standard entry policy but requires explicitly declared fees", () => {
    const input = researchFixture();
    const parsed = PaeResearchInputSchema.parse({ ...input, config: { fees: input.config.fees } });
    expect(parsed.config.policy).toEqual(input.config.policy);
    expect(PaeResearchInputSchema.safeParse({ ...input, config: { policy: input.config.policy } }).success).toBe(false);
  });

  it("rejects duplicate market identities while allowing other dates and symbols", () => {
    const input = researchFixture(); const market = input.markets[0];
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [market, structuredClone(market)] }).success).toBe(false);
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [market, { ...market, symbol: "OTHER" }, { ...market, sessionDate: "2026-03-10" }] }).success).toBe(true);
  });

  it("bounds quotes per market at 10000 without eagerly validating unavailable quote payloads", () => {
    const input = researchFixture(); const market = { ...input.markets[0], quotes: Array(10000).fill(null) };
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [market] }).success).toBe(true);
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [{ ...market, quotes: [...market.quotes, null] }] }).success).toBe(false);
  });

  it("caps aggregate quotes at 200000 even when every individual stream fits", () => {
    const input = researchFixture(); const quotes = Array(10000).fill(null);
    const markets = Array.from({ length: 20 }, (_, index) => ({ ...input.markets[0], symbol: `M${index}`, quotes }));
    expect(PaeResearchInputSchema.safeParse({ ...input, markets }).success).toBe(true);
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [...markets, { ...input.markets[0], symbol: "EXCESS", quotes: [null] }] }).success).toBe(false);
  });

  it("bounds market count independently of quote count", () => {
    const input = researchFixture(); const markets = Array.from({ length: 500 }, (_, index) => ({ ...input.markets[0], symbol: `M${index}`, quotes: [] }));
    expect(PaeResearchInputSchema.safeParse({ ...input, markets }).success).toBe(true);
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [...markets, { ...input.markets[0], quotes: [] }] }).success).toBe(false);
  });

  it("bounds history routing rows at 5000 and requires at least one", () => {
    const input = researchFixture(); const sessions = Array(5000).fill({ session: { sessionDate: "2026-05-01" } });
    expect(replayPaeResearch({ ...input, history: { ...input.history, sessions } }).sessions).toEqual([]);
    for (const rows of [[], [...sessions, sessions[0]]]) {
      expect(() => replayPaeResearch({ ...input, history: { ...input.history, sessions: rows } })).toThrow("Invalid PAE research input");
    }
  });

  it("rejects malformed calendar dates in every split and market date field", () => {
    const input = researchFixture();
    for (const field of ["developmentStart", "validationStart", "finalStart", "finalEndExclusive"] as const) {
      const raw = { ...input, manifest: { ...input.manifest, splits: { ...input.manifest.splits, [field]: "2026-02-30" } } };
      expect(() => PaeResearchInputSchema.safeParse(raw)).not.toThrow();
      expect(PaeResearchInputSchema.safeParse(raw).success).toBe(false);
    }
    expect(PaeResearchInputSchema.safeParse({ ...input, markets: [{ ...input.markets[0], sessionDate: "2026-02-30" }] }).success).toBe(false);
  });

  it.each([-1, NaN, Infinity, 8.64e12 + 1, "123"])("rejects invalid research horizons without throwing during safeParse: %j", asOf => {
    const raw = { ...researchFixture(), asOf };
    expect(() => PaeResearchInputSchema.safeParse(raw)).not.toThrow();
    expect(PaeResearchInputSchema.safeParse(raw).success).toBe(false);
  });

  it("rejects malformed provenance hashes and undeclared envelope fields", () => {
    const input = researchFixture();
    for (const codeSha256 of ["a".repeat(63), "a".repeat(65), "G".repeat(64), "A".repeat(64)]) {
      expect(PaeResearchInputSchema.safeParse({ ...input, manifest: { ...input.manifest, codeSha256 } }).success).toBe(false);
    }
    expect(PaeResearchInputSchema.safeParse({ ...input, portfolio: { cash: "7000" } }).success).toBe(false);
    expect(PaeResearchInputSchema.safeParse({ ...input, candidate: { ...input.candidate, promote: true } }).success).toBe(false);
  });

  it("caps submitted history at 250000 bars including unobserved reference sessions", () => {
    const input = researchFixture(); input.asOf = 0;
    const reference = opportunity("REFERENCE", "2026-02-06").row;
    // Reuse one payload to exercise the real count boundary without constructing a huge price history.
    const bars = Array(1000).fill(reference.bars[0]);
    const sessions = Array.from({ length: 250 }, (_, index) => ({ session: { ...reference.session, symbol: `REF${index}` }, bars }));
    expect(replayPaeResearch({ ...input, history: { ...input.history, sessions } }).sessions).toEqual([]);
    const excess = { session: { ...reference.session, symbol: "EXCESS" }, bars: [reference.bars[0]] };
    expect(() => replayPaeResearch({ ...input, history: { ...input.history, sessions: [...sessions, excess] } })).toThrow("PAE research history workload exceeds 250000 bars");
  }, 15000);

  it("permits exactly 500 selected symbol-sessions and rejects 501 before evaluation", () => {
    const input = researchFixture();
    const sessions = Array.from({ length: 501 }, (_, index) => ({ session: { ...input.history.sessions[0].session, symbol: `S${index}` }, bars: [] }));
    expect(replayPaeResearch({ ...input, history: { ...input.history, sessions: sessions.slice(0, 500) } }).sessions).toHaveLength(500);
    expect(() => replayPaeResearch({ ...input, history: { ...input.history, sessions } })).toThrow("PAE research evaluation exceeds 500 symbol-sessions");
  });
});
