import { createHash } from "node:crypto";
import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it } from "vitest";
import { replayPaeExperiments } from "../pae-experiments";
import { experimentFixture } from "./pae-experiment-fixtures";
import { RESEARCH_OPEN, RESEARCH_SIGNAL, researchQuote } from "./pae-research-fixtures";

type Experiment = ReturnType<typeof experimentFixture>;
const BASE_END = RESEARCH_OPEN + 3600;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Only preregisterable identity and base-end metadata enter this oracle. The
// registration seed stays fixed; no selector, candle outcome or PnL is searched.
function offsetFor(symbol: string, date = "2026-03-09", baseEnd = BASE_END) {
  const seed = experimentFixture().registration.randomOffsetSeed;
  for (let block = 0; block < 16; block++) {
    const bytes = createHash("sha256").update(JSON.stringify([
      "pae-random-offset.v1", seed, symbol, date, baseEnd, block,
    ])).digest();
    for (let byteIndex = 0; byteIndex < bytes.length; byteIndex++) {
      if (bytes[byteIndex] < 252) return {
        offset: bytes[byteIndex] % 6 + 1, digestSha256: bytes.toString("hex"), block, byteIndex,
      };
    }
  }
  throw new Error("Identity-only offset oracle exhausted");
}

function opportunity(symbol: string, date = "2026-03-09") {
  const input = experimentFixture();
  const open = Date.parse(`${date}T${date < "2026-03-08" ? "14" : "13"}:30:00Z`) / 1000;
  const shift = open - RESEARCH_OPEN;
  const row = input.baseline.history.sessions[0];
  row.session = { ...row.session, symbol, sessionDate: date, openTime: open, closeTime: open + 23400 };
  row.bars = row.bars.map(bar => ({ ...bar, time: bar.time + shift, receivedTime: bar.receivedTime + shift }));
  const market = input.baseline.markets[0];
  market.symbol = symbol;
  market.sessionDate = date;
  market.quotes = market.quotes.map(quote => ({ ...quote, symbol,
    eventTime: quote.eventTime + shift, receivedTime: quote.receivedTime + shift }));
  return { row, market };
}

function offsetFixture(offset: number) {
  for (let index = 0; index < 10000; index++) {
    const symbol = `SYNTHETIC-OFFSET-${index}`;
    if (offsetFor(symbol).offset !== offset) continue;
    const input = experimentFixture();
    const { row, market } = opportunity(symbol);
    input.baseline.history.sessions = [row];
    input.baseline.markets = [market];
    return input;
  }
  throw new Error("Identity-only fixture search exhausted");
}

function breakoutControlFixture() {
  const input = experimentFixture();
  input.baseline.candidate.variant = "PAE-B";
  input.baseline.history.sessions[0].bars = input.baseline.history.sessions[0].bars.map((bar, index) =>
    index >= 12 ? { ...bar, open: 99.05, high: 99.05, low: 99.05, close: 99.05, volume: 0.01 } : bar);
  input.baseline.markets[0].quotes = Array.from({ length: 6 }, (_, index) => {
    const end = RESEARCH_OPEN + (13 + index) * 300;
    return [researchQuote(end + 1.1, "99", "99.01"), researchQuote(end + 2, "99", "99.01"),
      researchQuote(end + 3, "99.4", "99.41")];
  }).flat();
  return input;
}

function selectedControl(input: Experiment) {
  const row = input.baseline.history.sessions[0];
  return row.session.openTime + 3600 + offsetFor(row.session.symbol, row.session.sessionDate, row.session.openTime + 3600).offset * 300;
}

function noPressure(input: Experiment) {
  input.baseline.history.sessions[0].bars = input.baseline.history.sessions[0].bars.map(bar =>
    ({ ...bar, open: 100, high: 100, low: 99, close: 100 }));
}

function expectNoPositiveClaims(report: ReturnType<typeof replayPaeExperiments>) {
  expect(report).toMatchObject({ researchOnly: true, executionAuthorized: false, promotionEligible: false,
    controlsCompleted: false, finalTestEvaluated: false, portfolioStressCompleted: false });
  for (const summary of [report.baseline.summary, report.randomOffset.summary, ...report.stresses.map(row => row.summary)]) {
    expect(summary).toMatchObject({ executedTrades: 0, completedTrades: 0, wins: 0, completedNetPnl: "0",
      winRate: null, netExpectancyCad: null, netExpectancyR: null, profitFactorStatus: "NO_TRADES" });
  }
  expect(report.stresses.every(row => row.status === "NO_EXECUTION")).toBe(true);
}

describe("independent experiment cohorts and population stability", () => {
  it.each([1, 2, 3, 4, 5, 6])("replays registered offset %i with the exact identity-only draw audit", offset => {
    const input = offsetFixture(offset);
    const before = structuredClone(input);
    const report = replayPaeExperiments(input);
    const symbol = input.baseline.history.sessions[0].session.symbol;
    expect(report.registration).toEqual(experimentFixture().registration);
    expect(report.randomOffset.sessions[0].result.draw).toEqual({ algorithm: "SHA256_REJECTION_BYTES_V1",
      ...offsetFor(symbol), decisionTime: BASE_END + 1, selectedBarEndTime: BASE_END + offset * 300 });
    expect(report.randomOffset.sessions[0].replay.signal.signal?.barEndTime).toBe(BASE_END + offset * 300);
    expect(report.randomOffset.summary.completedTrades).toBe(1);
    expect(input).toEqual(before);
  });

  it("carries an explicit 20-date volume calendar into real B baseline and control replays", () => {
    const input = breakoutControlFixture();
    const priorDates = ["2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12",
      "2026-02-13", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23",
      "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03",
      "2026-03-04", "2026-03-05", "2026-03-06"];
    Object.assign(input.baseline.history.sessions[0].bars[12], { open: 98.8, high: 99.2, low: 98.8, close: 99.1, volume: 300 });
    const references = priorDates.map(date => {
      const { row } = opportunity("TEST", date);
      return { ...row, bars: row.bars.slice(12, 18).map(bar => ({ ...bar, volume: 200 })) };
    });
    input.baseline.markets[0].quotes.splice(0, 3, researchQuote(RESEARCH_SIGNAL + 1.1, "99.09", "99.10"),
      researchQuote(RESEARCH_SIGNAL + 2, "99.09", "99.10"), researchQuote(RESEARCH_SIGNAL + 3, "99.60", "99.61"));
    const report = replayPaeExperiments({ ...input, baseline: { ...input.baseline,
      history: { ...input.baseline.history, sessions: [...references,
        { ...input.baseline.history.sessions[0], priorSessionDates: priorDates }] },
    } });
    expect(report.baseline.sessions).toHaveLength(6);
    const baseline = report.baseline.sessions.find(row => row.session.sessionDate === "2026-03-09")!;
    expect(baseline.signal.signal?.volumeBaseline).toMatchObject({ status: "AVAILABLE", sampleCount: 20,
      meanVolume: 200, sessionDates: priorDates });
    const control = report.randomOffset.sessions.find(row => row.replay.session.sessionDate === "2026-03-09")!;
    expect(control.result.signal.signal).toMatchObject({ volume: 0.01, volumeBaseline: null });
    expect(control.replay.execution?.status).toBe("CLOSED");
    for (const stress of report.stresses) {
      expect(stress.admittedIntents).toBe(1);
      expect(stress.sessions[0].execution?.plan).toEqual(baseline.entry!.plan);
    }
  });
  it.each(["IMMEDIATE", "DELAYED"])("classifies a real delayed-only base with candidate mode %s", mode => {
    const input = experimentFixture();
    input.baseline.candidate.mode = mode;
    input.baseline.history.sessions[0].bars[6].high = 100;
    const report = replayPaeExperiments(input);
    expect(report.cohorts[0].cohort).toBe("DELAYED_ONLY");
    const baseline = report.baseline.sessions[0];
    if (mode === "IMMEDIATE") {
      expect(baseline.baseDetection).toMatchObject({ status: "NO_BASE", base: null });
      expect(report.randomOffset.sessions[0].result.draw).toBeNull();
      expectNoPositiveClaims(report);
    } else {
      expect(baseline.baseDetection.base?.endTime).toBe(RESEARCH_SIGNAL);
      expect(baseline.baseDetection.candidates).toHaveLength(2);
      expect(report.randomOffset.sessions[0].result.draw).toMatchObject({
        ...offsetFor("TEST", "2026-03-09", RESEARCH_SIGNAL), decisionTime: RESEARCH_SIGNAL + 1,
      });
      expect(report.randomOffset.summary.executedTrades).toBe(1);
    }
  });

  it.each(["no-pressure", "failed-windows"])("retains terminal NEITHER_QUALIFIED for %s", kind => {
    const input = experimentFixture();
    if (kind === "no-pressure") noPressure(input);
    else input.baseline.history.sessions[0].bars = input.baseline.history.sessions[0].bars.map((bar, index) =>
      index >= 6 ? { ...bar, high: 101 } : bar);
    const report = replayPaeExperiments(input);
    expect(report.cohorts[0].cohort).toBe("NEITHER_QUALIFIED");
    expect(report.randomOffset.sessions[0].result).toMatchObject({ draw: null, signal: { status: "BASE_UNAVAILABLE", signal: null } });
    expect(report.comparison.neitherExecuted).toBe(1);
    expectNoPositiveClaims(report);
  });

  it.each([RESEARCH_OPEN + 300, RESEARCH_OPEN + 1801])("retains PENDING at causal horizon %i", asOf => {
    const input = experimentFixture();
    input.baseline.asOf = asOf;
    const report = replayPaeExperiments(input);
    expect(report.cohorts[0].cohort).toBe("PENDING");
    expect(report.randomOffset.sessions[0].result.draw).toBeNull();
    expectNoPositiveClaims(report);
  });

  it("keeps invalid data separate from terminal nonqualification", () => {
    const input = experimentFixture();
    input.baseline.history.sessions[0].bars[0].low = 0;
    const report = replayPaeExperiments(input);
    expect(report.cohorts[0].cohort).toBe("DATA_UNAVAILABLE");
    expect(report.baseline.sessions[0].baseDetection.status).toBe("CANCELLED");
    expect(report.randomOffset.summary.dataLimitedSessions).toBe(1);
    expectNoPositiveClaims(report);
  });

  it("is invariant to independent session and market permutations without mutating inputs", () => {
    const input = experimentFixture();
    const items = [opportunity("a"), opportunity("Z"), opportunity("A", "2026-03-10"), opportunity("A")];
    input.baseline.history.sessions = items.map(item => item.row);
    input.baseline.markets = items.map(item => item.market);
    input.baseline.asOf = Date.parse("2026-03-11T00:00:00Z") / 1000;
    const before = structuredClone(input);
    const expected = replayPaeExperiments(input);
    expect(expected.cohorts.map(row => [row.session.sessionDate, row.session.symbol])).toEqual([
      ["2026-03-09", "A"], ["2026-03-09", "Z"], ["2026-03-09", "a"], ["2026-03-10", "A"],
    ]);
    for (const order of [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]) {
      expect(replayPaeExperiments({ ...input, baseline: { ...input.baseline,
        history: { ...input.baseline.history, sessions: order.map(index => input.baseline.history.sessions[index]) },
        markets: [...input.baseline.markets].reverse(),
      } })).toEqual(expected);
    }
    expect(input).toEqual(before);
    expect(expected.baseline.sessions.every(row => row.execution?.ledger?.initialCash === "7000")).toBe(true);
    const reserved = expected.baseline.sessions.reduce((sum, row) => sum.plus(row.entry!.plan!.cashReservation), new Decimal("0"));
    expect(reserved.gt(input.baseline.initialCash)).toBe(true);
    expect(expected.warnings).toContain("FROZEN_INTENT_STRESSES_ARE_NOT_CAPITAL_CONSTRAINED_PORTFOLIO_CURVES");
    expect(expected.portfolioStressCompleted).toBe(false);
  });

  it("counts baseline-only and control-only admissions rather than implying superiority", () => {
    const input = experimentFixture();
    const chosen = selectedControl(input);
    input.baseline.markets[0].quotes = input.baseline.markets[0].quotes.filter(quote => quote.eventTime < chosen);
    expect(replayPaeExperiments(input).comparison).toEqual({ bothExecuted: 0, baselineOnlyExecuted: 1, controlOnlyExecuted: 0, neitherExecuted: 0 });
    const controlOnly = replayPaeExperiments(breakoutControlFixture());
    expect(controlOnly.comparison).toEqual({ bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 1, neitherExecuted: 0 });
    expect(controlOnly.warnings).toContain("UNMATCHED_FEASIBILITY_NOT_EVIDENCE_OF_SUPERIORITY");
    expect(controlOnly.controlsCompleted).toBe(false);
  });
});

describe("causal frozen-offset failures never select replacement candles", () => {
  it("retains missing control quote streams as data limitations, not losses", () => {
    const input = experimentFixture();
    input.baseline.markets = [];
    const report = replayPaeExperiments(input);
    expect(report.randomOffset.sessions[0].result.signal.status).toBe("SIGNAL_SELECTED");
    expect(report.randomOffset.sessions[0].replay).toMatchObject({ stage: "MARKET_DATA_MISSING",
      reason: "QUOTE_STREAM_MISSING", entry: null, execution: null });
    expect(report.randomOffset.summary).toMatchObject({ dataLimitedSessions: 1, losses: 0 });
    expectNoPositiveClaims(report);
  });

  it("does not replace an available malformed control admission row with later clean liquidity", () => {
    const input = experimentFixture();
    const chosen = selectedControl(input);
    const quotes = input.baseline.markets[0].quotes.map(quote => quote.eventTime === chosen + 1.1
      ? { receivedTime: chosen + 1.1, bid: "malformed" } : quote);
    const report = replayPaeExperiments({ ...input, baseline: { ...input.baseline,
      markets: [{ ...input.baseline.markets[0], quotes }],
    } });
    expect(report.randomOffset.sessions[0].result.draw?.selectedBarEndTime).toBe(chosen);
    expect(report.randomOffset.sessions[0].replay).toMatchObject({ stage: "ADMISSION_DATA_ERROR",
      reason: "INVALID_ADMISSION_QUOTE_ROW", entry: null, execution: null });
    expect(report.randomOffset.summary).toMatchObject({ dataLimitedSessions: 1, executedTrades: 0, wins: 0 });
  });

  it("excludes liquidity at the control's original five-second admission deadline", () => {
    const input = experimentFixture();
    const chosen = selectedControl(input);
    input.baseline.markets[0].quotes = [researchQuote(chosen + 5), researchQuote(chosen + 6)];
    input.baseline.asOf = chosen + 4.999;
    const pending = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(pending.replay.entry?.status).toBe("WAITING_FOR_QUOTE");
    input.baseline.asOf = chosen + 5;
    const expired = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(expired.result.draw).toEqual(pending.result.draw);
    expect(expired.replay).toMatchObject({ entry: { status: "EXPIRED", reason: "ENTRY_DEADLINE", plan: null }, execution: null });
  });
  it.each(["invalidation", "bad-volume", "halt", "missing", "late-prefix"])("fails closed on %s before the chosen bar", kind => {
    const input = offsetFixture(6);
    const bars = input.baseline.history.sessions[0].bars;
    if (kind === "invalidation") Object.assign(bars[12], { low: 98.4, close: 98.5 });
    if (kind === "bad-volume") bars[12].volume = 0;
    if (kind === "halt") Object.assign(bars[12], { quality: "HALTED" });
    if (kind === "missing") bars.splice(12, 1);
    if (kind === "late-prefix") bars[12].receivedTime = input.baseline.asOf + 100;
    const report = replayPaeExperiments(input);
    const control = report.randomOffset.sessions[0];
    const reason = kind === "invalidation" ? "CLOSE_BELOW_BASE" : kind === "bad-volume" ? "INVALID_OHLCV"
      : kind === "halt" ? "NON_CONTINUOUS_BAR" : "MISSING_BAR";
    expect(control.result.draw).toMatchObject({ offset: 6, selectedBarEndTime: BASE_END + 1800 });
    expect(control.result.signal).toMatchObject({ status: kind === "invalidation" ? "INVALIDATED" : "CANCELLED",
      signal: null, evaluations: [], termination: { reason } });
    expect(control.replay).toMatchObject({ stage: "NO_SIGNAL", reason, entry: null, execution: null });
    expect(report.randomOffset.summary.executedTrades).toBe(0);
  });

  it("waits for selected-candle publication and expires its original entry deadline", () => {
    const input = experimentFixture();
    const chosen = selectedControl(input);
    const bar = input.baseline.history.sessions[0].bars.find(row => row.time === chosen)!;
    bar.receivedTime = chosen + 5;
    input.baseline.asOf = chosen + 4.999;
    const pending = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(pending.result.signal.status).toBe("WAITING_FOR_SIGNAL");
    expect(pending.replay.entry).toBeNull();
    input.baseline.asOf = chosen + 5;
    const expired = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(expired.result.draw).toEqual(pending.result.draw);
    expect(expired.result.signal.signal?.decisionTime).toBe(chosen + 5);
    expect(expired.replay).toMatchObject({ entry: { status: "EXPIRED", reason: "ENTRY_DEADLINE" }, execution: null });
  });

  it("fails closed when the selected candle was observable at draw time", () => {
    const input = offsetFixture(1);
    input.baseline.history.sessions[0].bars = input.baseline.history.sessions[0].bars.map((bar, index) =>
      index <= 12 ? { ...bar, receivedTime: BASE_END + 301 } : bar);
    const control = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(control.result).toMatchObject({ limitation: "OFFSET_ALREADY_OBSERVABLE_AT_DRAW",
      draw: { offset: 1, decisionTime: BASE_END + 301 }, signal: { status: "CANCELLED", signal: null, termination: null } });
    expect(control.replay).toMatchObject({ reason: "OFFSET_ALREADY_OBSERVABLE_AT_DRAW", execution: null });
  });

  it("records an infeasible early-close offset only after observing the close", () => {
    const input = offsetFixture(6);
    const row = input.baseline.history.sessions[0];
    row.session.closeTime = BASE_END + 600;
    row.bars = row.bars.slice(0, 14);
    input.baseline.asOf = row.session.closeTime;
    const before = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(before.result.signal.status).toBe("WAITING_FOR_SIGNAL");
    input.baseline.asOf++;
    const after = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(after.result.draw).toEqual(before.result.draw);
    expect(after.result.draw?.selectedBarEndTime).toBe(BASE_END + 1800);
    expect(after.result.signal).toMatchObject({ status: "NO_SIGNAL", signal: null, evaluations: [] });
    expect(after.replay.execution).toBeNull();
  });

  it("ends the control setup at its first valid economically rejected quote", () => {
    const input = experimentFixture();
    const chosen = selectedControl(input);
    input.baseline.markets[0].quotes = input.baseline.markets[0].quotes.map(quote =>
      quote.eventTime === chosen + 1.1 ? { ...quote, bid: "98.89", ask: "98.90" } : quote);
    const control = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(control.result.signal.signal?.barEndTime).toBe(chosen);
    expect(control.replay).toMatchObject({ stage: "ADMISSION", reason: "ENTRY_ABOVE_CEILING",
      entry: { status: "REJECTED", plan: null, quoteRejections: [] }, execution: null });
    const prefix = structuredClone(input);
    prefix.baseline.markets[0].quotes = prefix.baseline.markets[0].quotes.filter(quote => quote.eventTime <= chosen + 1.1);
    expect(replayPaeExperiments(prefix).randomOffset.sessions[0]).toEqual(control);
  });
});

describe("B timing control bypasses candle and volume tests, not executable admission", () => {
  it("retains fee-driven capacity rejection despite bypassing B candle qualification", () => {
    const input = breakoutControlFixture();
    input.baseline.config.fees.buy.minimum = "100";
    input.baseline.config.fees.sell.minimum = "100";
    const control = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(control.result.signal.status).toBe("SIGNAL_SELECTED");
    expect(control.replay).toMatchObject({ entry: { status: "REJECTED", reason: "NO_CAPACITY", plan: null }, execution: null });
  });
  it.each([false, true])("admits a zero-range tiny-volume candle with explicit fees charged=%s", charged => {
    const input = breakoutControlFixture();
    if (charged) {
      input.baseline.config.fees.buy.minimum = "0.1";
      input.baseline.config.fees.sell.minimum = "0.1";
    }
    const report = replayPaeExperiments(input);
    expect(report.baseline.sessions[0].signal.signal).toBeNull();
    const control = report.randomOffset.sessions[0];
    expect(control.result.signal).toMatchObject({ status: "SIGNAL_SELECTED",
      signal: { close: 99.05, volume: 0.01, volumeBaseline: null }, evaluations: [{ rejections: [], volumeBaseline: null }] });
    expect(control.replay.entry?.status).toBe("PLANNED");
    const plan = control.replay.entry!.plan!;
    expect(plan).toMatchObject({ entryLimit: "99.02", stop: "98.9", target: "99.26",
      buyFee: charged ? "0.1" : "0", targetSellFee: charged ? "0.1" : "0" });
    expect(new Decimal(plan.cashReservation).lte(new Decimal(input.baseline.initialCash).mul(input.baseline.config.policy.grossExposureFraction))).toBe(true);
    expect(new Decimal(plan.plannedLoss).lte(new Decimal(input.baseline.initialCash).mul(input.baseline.config.policy.riskPerTradeFraction))).toBe(true);
    expect(report.randomOffset.summary).toMatchObject({ completedTrades: 1, completedFees: charged ? "0.2" : "0" });
    expect(report.stresses.every(row => row.admittedIntents === 0)).toBe(true);
  });

  it.each(["99", "98.99"])("still rejects a first ask %s that is not strictly above the frozen base high", ask => {
    const input = breakoutControlFixture();
    const chosen = selectedControl(input);
    const quote = input.baseline.markets[0].quotes.find(row => row.eventTime === chosen + 1.1)!;
    quote.ask = ask;
    quote.bid = new Decimal(ask).minus("0.01").toFixed();
    const control = replayPaeExperiments(input).randomOffset.sessions[0];
    expect(control.result.signal.status).toBe("SIGNAL_SELECTED");
    expect(control.replay).toMatchObject({ entry: { status: "REJECTED", reason: "BREAKOUT_ASK_NOT_ABOVE_BASE", plan: null }, execution: null });
  });

  it("keeps the B frozen limit rather than chasing later cheaper fill liquidity", () => {
    const input = breakoutControlFixture();
    const chosen = selectedControl(input);
    input.baseline.markets[0].quotes = [researchQuote(chosen + 1.1, "99", "99.01"),
      researchQuote(chosen + 2, "99.02", "99.03"), researchQuote(chosen + 2.5, "99", "99.01"),
      researchQuote(chosen + 3, "99.4", "99.41")];
    const report = replayPaeExperiments(input);
    const execution = report.randomOffset.sessions[0].replay.execution!;
    expect(execution).toMatchObject({ status: "UNFILLED", attemptConsumed: true, fills: [], plan: { entryLimit: "99.02" } });
    expect(execution.cancelledEntryQuantity).toBe(execution.plan!.quantity);
    expect(report.randomOffset.summary).toMatchObject({ unfilledEntries: 1, executedTrades: 0 });
  });
});

describe("experiment registration, workload boundaries and withheld stages", () => {
  it.each(["absent", "null", "number"])("rejects %s fee configuration without an implicit zero tariff", kind => {
    const input = experimentFixture();
    const { fees: _fees, ...policyOnly } = input.baseline.config;
    const config = kind === "absent" ? policyOnly : { ...policyOnly, fees: kind === "null" ? null : 0 };
    expect(() => replayPaeExperiments({ ...input, baseline: { ...input.baseline, config } })).toThrow("Invalid PAE experiment baseline");
  });

  it.each(["", "x".repeat(201), null, 0, undefined])("rejects invalid seed %j", randomOffsetSeed => {
    const input = experimentFixture();
    expect(() => replayPaeExperiments({ ...input, registration: { ...input.registration, randomOffsetSeed } })).toThrow("Invalid PAE experiment input");
  });

  it.each(["", " ", "x".repeat(201)])("rejects invalid registration id %j", id => {
    const input = experimentFixture();
    expect(() => replayPaeExperiments({ ...input, registration: { ...input.registration, id } })).toThrow("Invalid PAE experiment input");
  });

  it.each([-1, NaN, Infinity, 8.64e12 + 1])("rejects invalid preregistration timestamp %s", registeredAt => {
    const input = experimentFixture();
    expect(() => replayPaeExperiments({ ...input, registration: { ...input.registration, registeredAt } })).toThrow("Invalid PAE experiment input");
  });

  it("accepts registration just before development and rejects equality or later", () => {
    const input = experimentFixture();
    const start = Date.parse("2026-03-01T00:00:00Z") / 1000;
    input.registration.registeredAt = start - 0.001;
    input.registration.id = "x".repeat(200);
    expect(replayPaeExperiments(input).registration).toEqual(input.registration);
    for (const registeredAt of [start, start + 1]) {
      expect(() => replayPaeExperiments({ ...input, registration: { ...input.registration, registeredAt } })).toThrow("Experiment registration must precede development start");
    }
  });

  it.each(["envelope", "registration", "baseline"])("rejects unknown %s fields", level => {
    const input = experimentFixture();
    const raw = level === "envelope" ? { ...input, finalTestEvaluated: true }
      : level === "registration" ? { ...input, registration: { ...input.registration, unknown: true } }
      : { ...input, baseline: { ...input.baseline, unknown: true } };
    expect(() => replayPaeExperiments(raw)).toThrow(/Invalid PAE experiment/);
  });

  it("rejects invalid history routing before evaluating the study", () => {
    const input = experimentFixture();
    expect(() => replayPaeExperiments({ ...input, baseline: { ...input.baseline,
      history: { ...input.baseline.history, sessions: [{ session: { sessionDate: "2026-02-30" } }] },
    } })).toThrow("Invalid PAE experiment history routing");
  });

  it("accepts exactly 200 independent sessions and rejects 201", () => {
    const input = experimentFixture();
    noPressure(input);
    const template = input.baseline.history.sessions[0];
    input.baseline.history.sessions = Array.from({ length: 200 }, (_, index) => ({ ...template,
      session: { ...template.session, symbol: `SYNTHETIC-BOUND-${index}` } }));
    input.baseline.markets = [];
    const report = replayPaeExperiments(input);
    expect(report.cohorts).toHaveLength(200);
    expect(report.comparison.neitherExecuted).toBe(200);
    expectNoPositiveClaims(report);
    input.baseline.history.sessions.push({ ...template, session: { ...template.session, symbol: "SYNTHETIC-BOUND-200" } });
    expect(() => replayPaeExperiments(input)).toThrow("Experiment evaluation exceeds 200 symbol-sessions");
  });

  it("bounds total quote rows at 40000 even across unselected streams", () => {
    const input = experimentFixture();
    const market = input.baseline.markets[0];
    input.baseline.stage = "VALIDATION";
    input.baseline.markets = Array.from({ length: 5 }, (_, index) => ({ ...market, symbol: `BOUND-${index}`,
      quotes: Array.from({ length: 8000 }, (_, row) => ({ ...researchQuote(RESEARCH_SIGNAL + 1.1),
        symbol: `BOUND-${index}`, updateId: `synthetic-bound-${index}-${row}` })) }));
    expectNoPositiveClaims(replayPaeExperiments(input));
    input.baseline.markets[0].quotes.push({ ...input.baseline.markets[0].quotes[0], updateId: "synthetic-one-too-many" });
    expect(() => replayPaeExperiments(input)).toThrow("Experiment quote workload exceeds 40000 rows");
  });

  it.each(["empty-selected", "no-retained-history"])("does not fabricate wins for %s", kind => {
    const input = experimentFixture();
    const baseline = kind === "empty-selected" ? { ...input.baseline, stage: "VALIDATION" }
      : { ...input.baseline, history: { ...input.baseline.history,
        sessions: [{ session: { sessionDate: "2026-05-01" }, bars: "withheld-not-adapted" }] } };
    const report = replayPaeExperiments({ ...input, baseline });
    expect(report.cohorts).toEqual([]);
    expect(report.randomOffset.sessions).toEqual([]);
    expect(report.comparison).toEqual({ bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 0 });
    expectNoPositiveClaims(report);
    if (kind === "no-retained-history") {
      expect(report.baseline.historySource).toBeNull();
      expect(report.warnings).toContain("NO_HISTORY_BEFORE_EVALUATION_END");
    }
  });

  it("evaluates validation independently, withholds malformed final outcomes, and rejects FINAL", () => {
    const input = experimentFixture();
    const item = opportunity("TEST", "2026-04-06");
    input.baseline.stage = "VALIDATION";
    input.baseline.history.sessions = [item.row];
    input.baseline.markets = [item.market];
    input.baseline.asOf = item.row.session.closeTime + 1;
    const expected = replayPaeExperiments(input);
    expect(expected.baseline.summary.completedTrades).toBe(1);
    expect(expected.cohorts[0].session.sessionDate).toBe("2026-04-06");
    expect(replayPaeExperiments({ ...input, baseline: { ...input.baseline,
      history: { ...input.baseline.history, sessions: [...input.baseline.history.sessions,
        { session: { sessionDate: "2026-05-01" }, bars: "WITHHELD-FINAL-OUTCOMES" }] },
    } })).toEqual(expected);
    expect(() => replayPaeExperiments({ ...input, baseline: { ...input.baseline, stage: "FINAL" } })).toThrow("Invalid PAE experiment baseline");
  });
});

describe("fixed baseline intents, fingerprints and exceptional execution records", () => {
  it("freezes q, entry limit, stop, target and deadlines with auditable configuration hashes", () => {
    const input = experimentFixture();
    const before = structuredClone(input);
    const report = replayPaeExperiments(input);
    const plan = report.baseline.sessions[0].entry!.plan!;
    expect(plan).toMatchObject({ quantity: 63, entryLimit: "98.71", stop: "98.55", target: "99",
      entryDeadline: RESEARCH_SIGNAL + 5, holdingDeadline: RESEARCH_SIGNAL + 900,
      configSha256: hash({ fees: input.baseline.config.fees, tickRule: input.baseline.markets[0].tickRule,
              policy: input.baseline.config.policy }) });
    expect(report.configurationSha256).toBe(hash({ model: "pae-independent-experiments.v1", registration: input.registration,
      baselineConfigurationSha256: report.baseline.configurationSha256, baselineManifestSha256: report.baseline.manifestSha256,
      controlVersion: "pae-research-controls.v1", controls: ["RANDOM_OFFSET", { origin: "NO_PRESSURE_SUPPORT", applicableVariant: "PAE-R" },
              { origin: "ORDINARY_BREAKOUT", applicableVariant: "PAE-B" }], scenarios: ["ENTRY_ZERO_TICKS", "ENTRY_ONE_TICK", "ENTRY_TWO_TICKS", "EXIT_TWO_TICKS"] }));
    for (const stress of report.stresses) {
      expect(stress.frozenIntentsVerified).toBe(true);
      expect(stress.sessions[0].entry!.plan).toEqual(plan);
      expect(stress.sessions[0].execution!.plan).toEqual(plan);
      expect(Object.isFrozen(stress.sessions[0].entry!.plan)).toBe(true);
    }
    expect(report.stresses[1].sessions[0].execution).toEqual(report.baseline.sessions[0].execution);
    expect(input).toEqual(before);
    const changed = structuredClone(input);
    changed.baseline.manifest.codeSha256 = "c".repeat(64);
    expect(replayPaeExperiments(changed).configurationSha256).not.toBe(report.configurationSha256);
    changed.baseline.manifest.codeSha256 = input.baseline.manifest.codeSha256;
    changed.baseline.markets[0].quotes[2] = researchQuote(RESEARCH_SIGNAL + 3, "98.5", "98.51");
    expect(replayPaeExperiments(changed).configurationSha256).toBe(report.configurationSha256);
  });

  it.each(["open", "data-error"])("retains %s baseline exposure in one-tick stress without an exceptional-plan mismatch", kind => {
    const input = experimentFixture();
    const quotes = input.baseline.markets[0].quotes.slice(0, 2);
    const raw = { ...input, baseline: { ...input.baseline,
      asOf: kind === "open" ? RESEARCH_SIGNAL + 3 : input.baseline.asOf,
      markets: [{ ...input.baseline.markets[0], quotes: kind === "open" ? quotes : [...quotes, null] }],
    } };
    const report = replayPaeExperiments(raw);
    const baseline = report.baseline.sessions[0].execution!;
    expect(baseline.status).toBe(kind === "open" ? "OPEN" : "DATA_ERROR");
    expect(baseline.ledger!.positionQuantity).toBeGreaterThan(0);
    expect(report.stresses[1].sessions[0].execution).toEqual(baseline);
    expect(report.stresses[1].summary).toMatchObject({ executedTrades: 1, completedTrades: 0, unresolvedTrades: 1,
      netExpectancyCad: null, dataLimitedSessions: kind === "open" ? 0 : 1 });
    expect(report.stresses[1].status).toBe("INCONCLUSIVE_EXECUTION");
  });

  it("retains completed losses and fees when later execution data is malformed", () => {
    const input = experimentFixture();
    input.baseline.config.fees.buy.minimum = "0.1";
    input.baseline.config.fees.sell.minimum = "0.1";
    const quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2),
      researchQuote(RESEARCH_SIGNAL + 3, "98.5", "98.51"), researchQuote(RESEARCH_SIGNAL + 3.5, "98.5", "98.51"), null];
    const report = replayPaeExperiments({ ...input, baseline: { ...input.baseline, markets: [{ ...input.baseline.markets[0], quotes }] } });
    const baseline = report.baseline.sessions[0].execution!;
    expect(baseline).toMatchObject({ status: "DATA_ERROR", ledger: { positionQuantity: 0, feesPaid: "0.2" } });
    expect(Number(baseline.ledger!.realizedPnl)).toBeLessThan(0);
    expect(report.stresses[1].sessions[0].execution).toEqual(baseline);
    expect(report.stresses[1].summary).toMatchObject({ executedTrades: 1, completedTrades: 1, losses: 1,
      dataLimitedSessions: 1, completedFees: "0.2", unresolvedTrades: 0 });
  });

  it("preserves recovery losses with a null R denominator instead of dropping exceptional fills", () => {
    const input = experimentFixture();
    input.baseline.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1),
      researchQuote(RESEARCH_SIGNAL + 2, "98.4", "98.41"), researchQuote(RESEARCH_SIGNAL + 3, "98.3", "98.31")];
    const report = replayPaeExperiments(input);
    expect(report.baseline.summary).toMatchObject({ completedTrades: 1, losses: 1, missingRiskDenominators: 1, netExpectancyR: null });
    for (const stress of report.stresses) {
      const execution = stress.sessions[0].execution!;
      expect(execution.fills.at(-1)?.reason).toBe("RECOVERY");
      expect(execution.ledger).toMatchObject({ positionQuantity: 0, frozenRisk: null, realizedR: null });
      expect(Number(execution.ledger!.realizedPnl)).toBeLessThan(0);
      expect(stress.summary).toMatchObject({ executedTrades: 1, completedTrades: 1, losses: 1, missingRiskDenominators: 1, netExpectancyR: null });
      expect(stress.status).toBe("INCONCLUSIVE_EXECUTION");
      expect(execution.plan).toEqual(report.baseline.sessions[0].entry!.plan);
    }
    expect(report.stresses[1].sessions[0].execution).toEqual(report.baseline.sessions[0].execution);
  });
});
