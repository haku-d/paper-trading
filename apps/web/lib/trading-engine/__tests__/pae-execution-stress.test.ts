import { describe, expect, it } from "vitest";
import { PaeResearchInputSchema } from "../pae-research-config";
import { preparePaeResearchAdmission } from "../pae-research-admission";
import { replayPaeResearch } from "../pae-research";
import { simulatePaeExecution } from "../pae-execution";
import { summarizePaeResearch } from "../pae-research-summary";
import { runPaeExecutionStresses } from "../pae-execution-stress";
import type { PaeEntryInput } from "../pae-entry-contracts";
import type { PaeStressOpportunity } from "../pae-experiment-contracts";
import { researchFixture, researchQuote, RESEARCH_SIGNAL } from "./pae-research-fixtures";

function opportunity(fixture = researchFixture()): PaeStressOpportunity {
  const input = PaeResearchInputSchema.parse(fixture);
  const baseline = replayPaeResearch(input).sessions[0];
  if (!baseline.baseDetection.base || !baseline.signal.signal || !baseline.entry?.plan) throw new Error("Fixture must admit an intent");
  const seed: PaeEntryInput = {
    session: baseline.session, mode: input.candidate.mode, variant: input.candidate.variant,
    base: baseline.baseDetection.base, signal: baseline.signal.signal, quotes: [], asOf: baseline.asOf,
    config: { ...input.config, tickRule: input.markets[0].tickRule },
    portfolio: { accountId: input.accountId, availableTime: baseline.signal.signal.decisionTime, currency: "CAD",
      sessionStartEquity: input.initialCash, markedEquity: input.initialCash, equityHighWater: input.initialCash,
      cashAvailable: input.initialCash, openRisk: "0", grossExposure: "0", dayPnl: "0", openAndPendingPositions: 0,
      symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false },
  };
  const prepared = preparePaeResearchAdmission(seed, input.markets[0].quotes);
  expect(prepared.result).toEqual(baseline.entry);
  return { entry: prepared.entryInput, baseline, quotes: input.markets[0].quotes, asOf: baseline.asOf };
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function sample(count: number, dates = 20) {
  return Array.from({ length: count }, (_, i) => {
    const fixture = researchFixture();
    const symbol = "TEST-" + i;
    fixture.history.sessions[0].session.symbol = symbol;
    fixture.markets[0].symbol = symbol;
    fixture.markets[0].quotes.forEach(quote => { quote.symbol = symbol; });
    const day = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 23, 24, 25, 26, 27][i % dates];
    const date = `2026-03-${String(day).padStart(2, "0")}`;
    fixture.history.sessions[0].session.sessionDate = date;
    // Admission checks the calendar's symbol/date/time identity.
    const shift = Date.parse(`${date}T${day < 8 ? "14" : "13"}:30:00Z`) / 1000 - fixture.history.sessions[0].session.openTime;
    fixture.history.sessions[0].session.openTime += shift;
    fixture.history.sessions[0].session.closeTime += shift;
    fixture.history.sessions[0].bars.forEach(bar => { bar.time += shift; bar.receivedTime += shift; });
    fixture.markets[0].sessionDate = date;
    fixture.markets[0].quotes.forEach(quote => { quote.eventTime += shift; quote.receivedTime += shift; });
    fixture.asOf += shift;

    return opportunity(fixture);
  });
}

const options = () => PaeResearchInputSchema.parse(researchFixture()).execution;

describe("runPaeExecutionStresses", () => {
  it("rejects duplicate admitted intents instead of inflating execution evidence", () => {
    const item = opportunity();
    expect(() => runPaeExecutionStresses([item, structuredClone(item)], options())).toThrow(/duplicate/i);
  });
  it("rejects the same market opportunity under another account label", () => {
    const other = researchFixture(); other.accountId = "OTHER-research-account";
    expect(() => runPaeExecutionStresses([opportunity(), opportunity(other)], options())).toThrow(/duplicate/i);
  });
  it("does not pool different strategy candidates into one execution sample", () => {
    const delayed = researchFixture(); delayed.candidate.mode = "DELAYED";
    expect(() => runPaeExecutionStresses([opportunity(), opportunity(delayed)], options())).toThrow(/candidate/i);
  });
  it.each([false, true])("freezes every complete intent and preserves inputs with nonzero fees=%s", paid => {
    const fixture = researchFixture();
    if (paid) {
      fixture.config.fees.id = "mixed-fees";
      fixture.config.fees.buy = { fixed: "0.01", perShare: "0.001", notionalBps: "0.1", minimum: "0.02" };
      fixture.config.fees.sell = { fixed: "0.02", perShare: "0.001", notionalBps: "0.2", minimum: "0.03" };
    }
    const item = freeze(opportunity(fixture));
    const baselineOptions = freeze(options());
    const before = structuredClone({ item, baselineOptions });
    const reports = runPaeExecutionStresses([item], baselineOptions);
    expect(reports.map(r => [r.scenario, r.entrySlippageTicks, r.exitSlippageTicks])).toEqual([
      ["ENTRY_ZERO_TICKS", 0, 1], ["ENTRY_ONE_TICK", 1, 1], ["ENTRY_TWO_TICKS", 2, 1], ["EXIT_TWO_TICKS", 1, 2],
    ]);
    for (const report of reports) {
      const row = report.sessions[0];
      const expected = simulatePaeExecution({ version: "pae-execution.v1", entry: item.entry, quotes: item.quotes, asOf: item.asOf,
        options: { ...baselineOptions, entrySlippageTicks: report.entrySlippageTicks, exitSlippageTicks: report.exitSlippageTicks } });
      expect(row.execution).toEqual(expected);
      expect(row.execution?.plan).toEqual(item.baseline.entry!.plan);
      expect(row.entry).toEqual(item.baseline.entry);
      expect(row.reason).toBe(expected.reason);
      expect(report.frozenIntentsVerified).toBe(true);
      expect(report.admittedIntents).toBe(1);
      expect(report.summary).toEqual(summarizePaeResearch(report.sessions));
    }
    expect({ item, baselineOptions }).toEqual(before);
    expect(reports[0].sessions[0]).not.toBe(item.baseline);
    expect(reports[1].summary.completedFees === "0").toBe(!paid);
    expect(reports[0].sessions[0].execution!.fills[0].price).toBe("98.7");
    expect(reports[1].sessions[0].execution!.fills[0].price).toBe("98.71");
    expect(reports[0].summary.completedNetPnl).not.toBe(reports[1].summary.completedNetPnl);
    expect(reports[2].status).toBe("NO_EXECUTION");
    expect(reports[2].summary.netExpectancyCad).toBeNull();
    expect(reports[2].sessions[0].execution?.reason).toBe("IOC_LIMIT_EXCEEDED");
    expect(reports[2].sessions[0].execution?.fills).toEqual([]);
  });

  it("keeps partial target and gap-stop fills, order fees, and adverse exit differences", () => {
    const fixture = researchFixture();
    fixture.config.fees.id = "per-order-fees";
    fixture.config.fees.buy.fixed = "0.05";
    fixture.config.fees.sell.fixed = "0.05";
    fixture.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2, "98.69", "98.70", 10),
      researchQuote(RESEARCH_SIGNAL + 3, "99", "99.01", 4), researchQuote(RESEARCH_SIGNAL + 4, "98.4", "98.41", 3),
      researchQuote(RESEARCH_SIGNAL + 5, "98.3", "98.31", 3)];
    const item = opportunity(fixture);
    const reports = runPaeExecutionStresses([item], options());
    const baseline = reports[1].sessions[0].execution!;
    const exitStress = reports[3].sessions[0].execution!;
    expect(baseline.fills.map(f => [f.quantity, f.price, f.reason])).toEqual([
      [10, "98.71", "ENTRY"], [4, "99", "TARGET"], [3, "98.29", "STOP"],
    ]);
    expect(exitStress.fills.map(f => f.price)).toEqual(["98.71", "99", "98.28"]);
    expect(baseline.ledger?.positionQuantity).toBe(3);
    expect(baseline.ledger?.feesPaid).toBe("0.15");
    expect(reports[1].summary.partialEntries).toBe(1);
    expect(reports[1].summary.unresolvedTrades).toBe(1);
    expect(reports[1].executedSessionCount).toBe(1);
    expect(reports[1].status).toBe("INCONCLUSIVE_EXECUTION");
  });

  it("does not clip cap-exceeding fills or chase later cheaper quotes", () => {
    const item = opportunity();
    const quotes = [...item.quotes.slice(0, 2), researchQuote(RESEARCH_SIGNAL + 2.5, "98.67", "98.68"), ...item.quotes.slice(2)];
    const report = runPaeExecutionStresses([{ ...item, quotes }], options())[2];
    expect(report.sessions[0].execution?.fills).toEqual([]);
    expect(report.sessions[0].execution?.cancelledEntryQuantity).toBe(item.baseline.entry!.plan!.quantity);
    expect(report.summary.unfilledEntries).toBe(1);
  });

  it("retains executed recovery losses and null R from below-stop improvement", () => {
    const fixture = researchFixture();
    fixture.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2, "98.4", "98.41"),
      researchQuote(RESEARCH_SIGNAL + 3, "98.3", "98.31")];
    const reports = runPaeExecutionStresses([opportunity(fixture)], options());
    for (const report of reports) {
      const execution = report.sessions[0].execution!;
      expect(execution.fills.at(-1)?.reason).toBe("RECOVERY");
      expect(Number(execution.ledger?.realizedPnl)).toBeLessThan(0);
      expect(execution.ledger?.frozenRisk).toBeNull();
      expect(execution.ledger?.realizedR).toBeNull();
      expect(report.summary.losses).toBe(1);
      expect(report.summary.missingRiskDenominators).toBe(1);
      expect(report.status).toBe("INCONCLUSIVE_EXECUTION");
    }
  });

  it("retains fee-driven recovery losses with a positive frozen risk denominator", () => {
    const fixture = researchFixture();
    fixture.config.fees.id = "minimum-order-cost";
    fixture.config.fees.buy.minimum = "0.3";
    fixture.config.fees.sell.minimum = "0.3";
    fixture.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2, "98.69", "98.70", 1),
      researchQuote(RESEARCH_SIGNAL + 3, "98.6", "98.61", 1)];
    const item = opportunity(fixture);
    const report = runPaeExecutionStresses([item], options())[1];
    const execution = report.sessions[0].execution!;
    expect(execution.plan).toEqual(item.baseline.entry!.plan);
    expect(execution.breaches).toContain("FILLED_ECONOMICS_FAILED");
    expect(execution.fills.at(-1)?.reason).toBe("RECOVERY");
    expect(execution.ledger?.realizedPnl).toBe("-0.72");
    expect(Number(execution.ledger?.frozenRisk)).toBeGreaterThan(0);
    expect(Number(execution.ledger?.realizedR)).toBeLessThan(0);
    expect(report.summary.executedTrades).toBe(1);
    expect(report.summary.losses).toBe(1);
  });

  it("only changes ticks with non-default latency, timeout and protection settings", () => {
    const item = freeze(opportunity());
    const custom = freeze({ ...options(), entryLatencySeconds: 0.4, exitLatencySeconds: 0.3,
      protectionLatencySeconds: 0.5, entryQuoteTimeoutSeconds: 1.5, protectionOutcome: "REJECTED" as const });
    for (const report of runPaeExecutionStresses([item], custom)) {
      expect(report.sessions[0].execution).toEqual(simulatePaeExecution({ version: "pae-execution.v1", entry: item.entry,
        options: { ...custom, entrySlippageTicks: report.entrySlippageTicks, exitSlippageTicks: report.exitSlippageTicks },
        quotes: item.quotes, asOf: item.asOf }));
      expect(Object.isFrozen(report.sessions[0].entry!.plan)).toBe(true);
    }
  });

  it("allows two-tick execution after price improvement without resizing or widening the cap", () => {
    const item = opportunity();
    const quotes = [item.quotes[0], researchQuote(RESEARCH_SIGNAL + 2, "98.68", "98.69"), ...item.quotes.slice(2)];
    const report = runPaeExecutionStresses([{ ...item, quotes }], options())[2];
    expect(report.sessions[0].execution?.plan).toEqual(item.baseline.entry!.plan);
    expect(report.sessions[0].execution?.fills[0].price).toBe("98.71");
    expect(report.sessions[0].execution?.fills[0].quantity).toBe(item.baseline.entry!.plan!.quantity);
    expect(report.summary.executedTrades).toBe(1);
    expect(report.status).toBe("INCONCLUSIVE_EXECUTION");
  });

  it("prioritizes sparse counts over execution data errors and retains open exposure", () => {
    const item = opportunity();
    const report = runPaeExecutionStresses([{ ...item, quotes: [...item.quotes.slice(0, 2), null] }], options())[1];
    expect(report.sessions[0].execution?.status).toBe("DATA_ERROR");
    expect(report.sessions[0].execution?.ledger?.positionQuantity).toBeGreaterThan(0);
    expect(report.summary.dataLimitedSessions).toBe(1);
    expect(report.summary.unresolvedTrades).toBe(1);
    expect(report.status).toBe("INCONCLUSIVE_EXECUTION");
  });

  it("reports empty and all-unfilled samples without positive claims", () => {
    for (const report of runPaeExecutionStresses([], options())) {
      expect(report.status).toBe("NO_EXECUTION");
      expect(report.executedSessionCount).toBe(0);
      expect(report.summary.netExpectancyR).toBeNull();
    }
    const item = opportunity();
    const quotes = [item.quotes[0], researchQuote(RESEARCH_SIGNAL + 2, "98.72", "98.73")];
    expect(runPaeExecutionStresses([{ ...item, quotes }], options()).every(r => r.status === "NO_EXECUTION")).toBe(true);
  });

  it.each([[29, 20], [30, 19]])("requires both execution thresholds: %i trades / %i dates", (count, dates) => {
    expect(runPaeExecutionStresses(sample(count, dates), options())[1].status).toBe("INCONCLUSIVE_EXECUTION");
  });

  it("reports sufficient counts descriptively, never as a promotion verdict", () => {
    const reports = runPaeExecutionStresses(sample(30), options());
    expect(reports[1].status).toBe("DESCRIPTIVE_EXECUTION");
    expect(reports[1].executedSessionCount).toBe(20);
    expect(reports[1].summary.executedTrades).toBe(30);
    expect(reports[1].sessions.every(row => row.execution?.promotionEligible === false)).toBe(true);
    expect(reports[2].status).toBe("NO_EXECUTION");
  });

  it.each(["open", "error", "audit", "null-risk"])("flags sufficient but data-limited executions: %s", kind => {
    const items = sample(30);
    for (const item of items) {
      const time = item.entry.signal.barEndTime;
      if (kind === "open") item.quotes = item.quotes.slice(0, 2);
      if (kind === "error") item.quotes = [...item.quotes, null];
      if (kind === "audit") item.baseline.audit.issues.push({ code: "SYNTHETIC_DATA_LIMITATION", barIndex: 0, endTime: time });
      if (kind === "null-risk") item.quotes = [item.quotes[0],
              { ...researchQuote(time + 2, "98.4", "98.41"), symbol: item.entry.session.symbol },
              { ...researchQuote(time + 3, "98.3", "98.31"), symbol: item.entry.session.symbol }];
    }
    const report = runPaeExecutionStresses(items, options())[1];
    expect(report.executedSessionCount).toBe(20);
    expect(report.status).toBe("INCONCLUSIVE_DATA");
    if (kind === "error") {
      expect(report.summary.dataLimitedSessions).toBe(30);
      expect(report.summary.completedTrades).toBe(30);
      expect(report.sessions[0].reason).toBe(report.sessions[0].execution?.reason);
    }
    if (kind === "null-risk") expect(report.summary.missingRiskDenominators).toBe(30);
  });

  it("counts dates of any filled exposure, not just completed trades", () => {
    const items = sample(30);
    items.forEach(item => { item.quotes = item.quotes.slice(0, 2); });
    const report = runPaeExecutionStresses(items, options())[1];
    expect(report.summary.completedSessionCount).toBe(0);
    expect(report.executedSessionCount).toBe(20);
    expect(report.status).toBe("INCONCLUSIVE_DATA");
  });

  it.each(["quantity", "entryLimit", "stop", "target", "decisionTime", "entryDeadline", "holdingDeadline", "configSha256",
    "feeScheduleId", "buyFee", "targetSellFee", "stopSellFee", "plannedLoss", "attemptKey", "cashReservation"])("rejects forged baseline plan field %s", field => {
    const item = opportunity();
    const plan = { ...item.baseline.entry!.plan! };
    Object.assign(plan, { [field]: typeof plan[field as keyof typeof plan] === "number" ? 999 : "forged" });
    item.baseline.entry = { ...item.baseline.entry!, plan };
    expect(() => runPaeExecutionStresses([item], options())).toThrow(/intent|plan/i);
  });

  it.each(["symbol", "date", "horizon", "future-entry", "no-plan", "rejected", "config", "signal", "session", "not-first", "bad-quotes", "no-prepared-plan", "forged-entry-quote"])("fails closed for mismatched %s", kind => {
    const item = structuredClone(opportunity());
    if (kind === "symbol") item.baseline.session.symbol = "OTHER";
    if (kind === "date") item.baseline.session.sessionDate = "2026-03-10";
    if (kind === "horizon") item.asOf--;
    if (kind === "future-entry") item.entry.asOf = item.asOf + 1;
    if (kind === "no-plan") item.baseline.entry!.plan = null;
    if (kind === "rejected") item.baseline.entry!.status = "REJECTED";
    if (kind === "config") item.entry.config.fees.buy.fixed = "1";
    if (kind === "signal") item.entry.signal = { ...item.entry.signal, close: item.entry.signal.close + 0.01 };
    if (kind === "session") item.entry.session.closeTime--;
    if (kind === "not-first") item.entry = { ...item.entry, quotes: [], asOf: item.baseline.asOf };
    if (kind === "bad-quotes") item.quotes = [null];
    if (kind === "no-prepared-plan") item.entry.portfolio.killSwitchActive = true;
    if (kind === "forged-entry-quote") item.entry.quotes = item.entry.quotes.map(quote => ({ ...quote, askSize: 1 }));
    expect(() => runPaeExecutionStresses([item], options())).toThrow();
  });

  it("rejects invalid baseline execution options and bounds opportunities to 200", () => {
    expect(() => runPaeExecutionStresses([], { ...options(), entrySlippageTicks: 0 })).toThrow();
    expect(() => runPaeExecutionStresses([], { ...options(), exitSlippageTicks: 2 })).toThrow();
    expect(() => runPaeExecutionStresses([], { ...options(), entryLatencySeconds: -1 })).toThrow();
    const item = opportunity();
    expect(() => runPaeExecutionStresses(Array(201).fill(item), options())).toThrow(/200/);
    expect(runPaeExecutionStresses(sample(200), options())[1].admittedIntents).toBe(200);
  });
});
