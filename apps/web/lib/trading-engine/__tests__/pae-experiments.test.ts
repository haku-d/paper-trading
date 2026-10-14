import { describe, expect, it } from "vitest";
import { replayPaeExperiments } from "../pae-experiments";
import { experimentFixture } from "./pae-experiment-fixtures";
import { RESEARCH_OPEN, RESEARCH_SIGNAL } from "./pae-research-fixtures";

describe("preregistered independent random control and execution stress", () => {
  it("compares a seeded control while keeping all stress intent prices and quantities fixed", () => {
    const report = replayPaeExperiments(experimentFixture());
    expect(report).toMatchObject({ status: "PROVISIONAL_INDEPENDENT_CONTROL_AND_STRESS", controlsCompleted: false,
      finalTestEvaluated: false, promotionEligible: false, executionAuthorized: false, portfolioStressCompleted: false });
    expect(report.baseline.summary.completedNetPnl).toBe("18.27");
    expect(report.randomOffset.summary.completedTrades).toBe(1);
    expect(report.comparison).toEqual({ bothExecuted: 1, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 0 });
    expect(report.cohorts[0].cohort).toBe("IMMEDIATE_QUALIFIED");
    const plan = report.baseline.sessions[0].entry?.plan;
    for (const stress of report.stresses) {
      expect(stress.frozenIntentsVerified).toBe(true); expect(stress.sessions[0].execution?.plan).toEqual(plan);
    }
    expect(report.stresses.find(row => row.scenario === "ENTRY_TWO_TICKS")).toMatchObject({ status: "NO_EXECUTION", summary: { executedTrades: 0, netExpectancyCad: null } });
    expect(report.stresses.find(row => row.scenario === "ENTRY_ONE_TICK")?.sessions[0].execution).toEqual(report.baseline.sessions[0].execution);
  });
  it("supports nonzero fees without altering the experiment tariff between scenarios", () => {
    const input = experimentFixture(); input.baseline.config.fees.buy.minimum = "0.1"; input.baseline.config.fees.sell.minimum = "0.1";
    const report = replayPaeExperiments(input);
    expect(report.baseline.summary.completedNetPnl).toBe("18.07");
    expect(report.randomOffset.summary.completedFees).toBe("0.2");
    for (const stress of report.stresses.filter(row => row.summary.executedTrades > 0)) expect(stress.summary.completedFees).toBe("0.2");
  });
  it("freezes the offset before post-base outcomes and leaves pending prefixes pending", () => {
    const input = experimentFixture(); input.baseline.asOf = RESEARCH_OPEN + 3601;
    const early = replayPaeExperiments(input); const draw = early.randomOffset.sessions[0].result.draw;
    expect(draw).not.toBeNull(); expect(early.randomOffset.sessions[0].result.signal.status).toBe("WAITING_FOR_SIGNAL");
    input.baseline.asOf = RESEARCH_SIGNAL + 1800;
    const later = replayPaeExperiments(input);
    expect(later.randomOffset.sessions[0].result.draw).toEqual(draw);
  });
  it("keeps the same draw for immediate-qualified delayed mode", () => {
    const input = experimentFixture(); const immediate = replayPaeExperiments(input); input.baseline.candidate.mode = "DELAYED";
    expect(replayPaeExperiments(input).randomOffset.sessions[0].result.draw).toEqual(immediate.randomOffset.sessions[0].result.draw);
  });
  it("retains exclusions and no-trade dates without selecting a replacement offset", () => {
    const input = experimentFixture(); input.baseline.markets = [];
    const report = replayPaeExperiments(input);
    expect(report.randomOffset.summary).toMatchObject({ sessions: 1, executedTrades: 0, dataLimitedSessions: 1 });
    expect(report.stresses.every(row => row.status === "NO_EXECUTION")).toBe(true);
  });
  it("withholds later-stage/final outcomes before evaluating either population", () => {
    const input = experimentFixture(); const before = replayPaeExperiments(input);
    const raw = { ...input, baseline: { ...input.baseline, history: { ...input.baseline.history,
      sessions: [...input.baseline.history.sessions, { session: { sessionDate: "2026-05-01" }, bars: "withheld-final" }] } } };
    expect(replayPaeExperiments(raw)).toEqual(before);
    expect(() => replayPaeExperiments({ ...input, baseline: { ...input.baseline, stage: "FINAL" } })).toThrow();
  });
  it("reports pending versus invalid-data cohorts rather than fabricated unqualified failures", () => {
    const input = experimentFixture(); input.baseline.asOf = RESEARCH_OPEN + 300;
    expect(replayPaeExperiments(input).cohorts[0].cohort).toBe("PENDING");
    input.baseline.asOf = RESEARCH_OPEN + 1801; input.baseline.history.sessions[0].bars[0].low = 0;
    expect(replayPaeExperiments(input).cohorts[0].cohort).toBe("DATA_UNAVAILABLE");
  });
  it("requires a pre-development experiment registration and explicit seed", () => {
    const input = experimentFixture(); input.registration.registeredAt = RESEARCH_OPEN;
    expect(() => replayPaeExperiments(input)).toThrow();
    expect(() => replayPaeExperiments({ ...experimentFixture(), registration: { id: "no-seed", registeredAt: 0 } })).toThrow();
  });
  it("requires one-tick baseline entry/exit for the fixed stress matrix", () => {
    const input = experimentFixture(); input.baseline.execution.entrySlippageTicks = 0;
    expect(() => replayPaeExperiments(input)).toThrow();
    input.baseline.execution.entrySlippageTicks = 1; input.baseline.execution.exitSlippageTicks = 2;
    expect(() => replayPaeExperiments(input)).toThrow();
  });
  it("separates audited opening-price defects from a valid unqualified cohort", () => {
    const input = experimentFixture();
    input.baseline.history.sessions[0].bars = input.baseline.history.sessions[0].bars.map(bar => ({ ...bar, open: 100, high: 100, low: 99, close: 100, volume: 1000 }));
    expect(replayPaeExperiments(input).cohorts[0].cohort).toBe("NEITHER_QUALIFIED");
    input.baseline.history.sessions[0].bars[0].open = 99.5;
    expect(replayPaeExperiments(input).cohorts[0].cohort).toBe("DATA_UNAVAILABLE");
  });
  it("does not let later irrelevant audits rewrite an already-established qualification", () => {
    const input = experimentFixture(); input.baseline.history.sessions[0].bars[49].low = 0;
    const report = replayPaeExperiments(input);
    expect(report.baseline.summary.dataLimitedSessions).toBe(1);
    expect(report.cohorts[0].cohort).toBe("IMMEDIATE_QUALIFIED");
  });
  it.each([null, {}, { version: "wrong" }])("rejects malformed experiment envelopes: %j", raw => {
    expect(() => replayPaeExperiments(raw)).toThrow();
  });
});
