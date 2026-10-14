import { describe, expect, it } from "vitest";
import { replayPaeExperiments } from "../pae-experiments";
import { runPaeExperimentsCli } from "../pae-experiments-cli";
import { experimentFixture } from "./pae-experiment-fixtures";
import { researchQuote, RESEARCH_OPEN } from "./pae-research-fixtures";

const priorDates = [
  "2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12",
  "2026-02-13", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
  "2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27",
  "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06",
];

function breakoutFixture() {
  const input = experimentFixture();
  input.baseline.candidate.variant = "PAE-B";
  // Reference sessions supply volume, not additional evaluated opportunities.
  input.baseline.manifest.splits.developmentStart = "2026-03-09";
  const current = input.baseline.history.sessions[0];
  current.session.openingPrice = 102;
  current.bars = current.bars.map(bar => ({ ...bar, open: 102, high: 102, low: 100, close: 102, volume: 1000 }));
  Object.assign(current.bars[6], { high: 102.4, low: 102, close: 102.3, volume: 300 });
  const references = priorDates.map(sessionDate => {
    const openTime = Date.parse(`${sessionDate}T14:30:00Z`) / 1000;
    return { priorSessionDates: undefined as string[] | undefined,
          session: { ...current.session, sessionDate, openTime, closeTime: openTime + 23400 },
      bars: current.bars.map((bar, index) => {
        const time = openTime + (index + 1) * 300;
        return { ...bar, time, receivedTime: time, volume: 200 };
      }) };
  });
  const end = current.bars[6].time;
  input.baseline.markets[0].quotes = [researchQuote(end + 1.1, "102.09", "102.10"),
    researchQuote(end + 2, "102.09", "102.10"), researchQuote(end + 3, "104", "104.01")];
  return { ...input, baseline: { ...input.baseline, history: { ...input.baseline.history,
    sessions: [...references, { ...current, priorSessionDates: [...priorDates] }] } } };
}

function noPressureSupportFixture() {
  const input = experimentFixture();
  const current = input.baseline.history.sessions[0];
  current.bars = current.bars.map((bar, index) => ({ ...bar,
    open: index < 6 ? 101.8 : index === 12 ? 101.7 : 101.8,
    high: 102, low: index < 6 ? 101 : 101.5,
    close: index === 12 ? 101.7 : 101.8, volume: index < 6 ? 1000 : 500 }));
  // The opening bar anchors provenance; every later bar stays above the opening.
  Object.assign(current.bars[0], { open: current.session.openingPrice, low: current.session.openingPrice });
  const end = current.bars[12].time;
  input.baseline.markets[0].quotes = [researchQuote(end + 1.1, "101.59", "101.60"),
    researchQuote(end + 2, "101.59", "101.60"), researchQuote(end + 3, "102", "102.01")];
  return input;
}

const breakout = (input = breakoutFixture()) => replayPaeExperiments(input).controls.find(group => group.origin === "ORDINARY_BREAKOUT")!;

const support = (input = experimentFixture()) => replayPaeExperiments(input).controls.find(group => group.origin === "NO_PRESSURE_SUPPORT")!;

describe("independent research controls integration", () => {
  it("executes support control with honest level statistics and origin-stamped plans", () => {
    const report = replayPaeExperiments(experimentFixture());
    const group = report.controls.find(row => row.origin === "NO_PRESSURE_SUPPORT")!;
    expect(report.controlSoftwareCompleted).toBe(true);
    expect(report.controlsCompleted).toBe(false);
    expect(group.status).toBe("EVALUATED");
    expect(group.summary).toMatchObject({ qualifiedLevelWindows: 1, completedTrades: 1, completedNetPnl: "18.27", completedFees: "0" });
    expect(group.summary).not.toHaveProperty("pressureEvents");
    expect(group.summary).not.toHaveProperty("qualifiedBases");
    expect(group.sessions[0]).not.toHaveProperty("baseDetection");
    expect(group.sessions[0].entry?.plan).toMatchObject({ researchOrigin: "NO_PRESSURE_SUPPORT", controlVersion: "pae-research-controls.v1" });
    expect(group.comparison).toEqual({ bothExecuted: 1, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 0 });
    expect(report.controls.find(row => row.origin === "ORDINARY_BREAKOUT")).toMatchObject({ status: "NOT_APPLICABLE", sessions: [], summary: null, comparison: null });
    expect(report.warnings).not.toContain("NO_PRESSURE_SUPPORT_AND_ORDINARY_BREAKOUT_CONTROLS_NOT_IMPLEMENTED");
  });
  it("uses explicit nonzero fees on both sides", () => {
    const input = experimentFixture();
    input.baseline.config.fees.buy.minimum = "0.1";
    input.baseline.config.fees.sell.minimum = "0.1";
    expect(support(input).summary).toMatchObject({ completedNetPnl: "18.07", completedFees: "0.2" });
  });
  it("keeps the selected setup and records missing market data without replacement", () => {
    const input = experimentFixture(); input.baseline.markets = [];
    const group = support(input);
    expect(group.sessions[0]).toMatchObject({ stage: "MARKET_DATA_MISSING", reason: "QUOTE_STREAM_MISSING" });
    expect(group.summary).toMatchObject({ selectedSignals: 1, dataLimitedSessions: 1, executedTrades: 0 });
  });
  it("marks B controls applicable independently of R without substituting missing history", () => {
    const input = experimentFixture(); input.baseline.candidate.variant = "PAE-B";
    const groups = replayPaeExperiments(input).controls;
    expect(groups.find(row => row.origin === "NO_PRESSURE_SUPPORT")).toMatchObject({ status: "NOT_APPLICABLE", summary: null });
    const breakout = groups.find(row => row.origin === "ORDINARY_BREAKOUT")!;
    expect(breakout.status).toBe("EVALUATED");
    expect(breakout.sessions[0].control.signal.evaluations.some(row => row.rejections.includes("VOLUME_BASELINE_UNAVAILABLE"))).toBe(true);
    expect(breakout.summary?.executedTrades).toBe(0);
  });
  it.each(["0", "0.5"])("selects and executes a genuine wide B control with explicit %s fixed fees", fixed => {
    const input = breakoutFixture();
    input.baseline.config.fees.buy.fixed = fixed;
    input.baseline.config.fees.sell.fixed = fixed;
    const before = structuredClone(input);
    const report = replayPaeExperiments(input);
    const group = report.controls.find(row => row.origin === "ORDINARY_BREAKOUT")!;
    expect(input).toEqual(before);
    expect(report.baseline.sessions).toHaveLength(1);
    expect(report.baseline.sessions[0].baseDetection).toMatchObject({ status: "NO_PRESSURE", pressure: null, base: null });
    expect(group.sessions).toHaveLength(1);
    const row = group.sessions[0];
    expect(row.control.levels).toMatchObject({ high: 102, low: 100, width: 2, endTime: RESEARCH_OPEN + 1800 });
    expect(row.signal).toMatchObject({ status: "SIGNAL_SELECTED", signal: { barEndTime: RESEARCH_OPEN + 2100,
      close: 102.3, volume: 300, volumeBaseline: { status: "AVAILABLE", sampleCount: 20,
        meanVolume: 200, meanVolumeExact: "200", sessionDates: priorDates } } });
    expect(row.signal.evaluations).toHaveLength(1);
    expect(row.signal.evaluations[0].rejections).toEqual([]);
    expect(row).not.toHaveProperty("baseDetection");
    expect(row.entry).toMatchObject({ status: "PLANNED", plan: { researchOrigin: "ORDINARY_BREAKOUT",
      controlVersion: "pae-research-controls.v1", buyFee: fixed, targetSellFee: fixed } });
    expect(row.execution).toMatchObject({ status: "CLOSED", ledger: { positionQuantity: 0, feesPaid: fixed === "0" ? "0" : "1" } });
    expect(row.execution?.plan).toEqual(row.entry?.plan);
    expect(row.execution?.fills.map(fill => fill.reason)).toEqual(["ENTRY", "TARGET"]);
    expect(group.summary).toMatchObject({ qualifiedLevelWindows: 1, selectedSignals: 1, plannedEntries: 1,
      executedTrades: 1, completedTrades: 1, completedFees: fixed === "0" ? "0" : "1" });
    expect(group.summary?.completedNetPnl).toBe(row.execution?.ledger?.realizedPnl);
    expect(group.summary).not.toHaveProperty("pressureEvents");
    expect(group.summary).not.toHaveProperty("qualifiedBases");
    expect(group.comparison).toEqual({ bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 1, neitherExecuted: 0 });
    expect(report).toMatchObject({ controlSoftwareCompleted: true, controlsCompleted: false, researchOnly: true,
      executionAuthorized: false, promotionEligible: false, finalTestEvaluated: false });
  });

  it.each(["0", "0.5"])("executes support above the opening price without pressure with %s fixed fees", fixed => {
    const input = noPressureSupportFixture();
    input.baseline.config.fees.buy.fixed = fixed;
    input.baseline.config.fees.sell.fixed = fixed;
    expect(input.baseline.history.sessions[0].bars.slice(1).every(bar => bar.low > 100)).toBe(true);
    const report = replayPaeExperiments(input);
    expect(report.baseline.sessions[0].baseDetection).toMatchObject({ status: "NO_PRESSURE", pressure: null, base: null });
    const group = report.controls.find(row => row.origin === "NO_PRESSURE_SUPPORT")!;
    const row = group.sessions[0];
    expect(row.control.levels).toMatchObject({ high: 102, low: 101.5, width: 0.5, endTime: RESEARCH_OPEN + 3600 });
    expect(row.signal).toMatchObject({ status: "SIGNAL_SELECTED", signal: { barEndTime: RESEARCH_OPEN + 3900,
      close: 101.7, volumeBaseline: null } });
    expect(row.entry).toMatchObject({ status: "PLANNED", plan: { researchOrigin: "NO_PRESSURE_SUPPORT",
      buyFee: fixed, targetSellFee: fixed } });
    expect(row.execution).toMatchObject({ status: "CLOSED", ledger: { positionQuantity: 0, feesPaid: fixed === "0" ? "0" : "1" } });
    expect(row.execution?.plan).toEqual(row.entry?.plan);
    expect(group.summary).toMatchObject({ selectedSignals: 1, executedTrades: 1, completedTrades: 1,
      completedFees: fixed === "0" ? "0" : "1" });
    expect(group.comparison).toEqual({ bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 1, neitherExecuted: 0 });
  });

  it("keeps the first B signal after economic rejection instead of replacing it with a feasible later breakout", () => {
    const input = breakoutFixture();
    const current = input.baseline.history.sessions.at(-1)!;
    current.bars[0].low = 80;
    Object.assign(current.bars[7], { open: 102.3, high: 102.8, low: 102.3, close: 102.7, volume: 300 });
    const later = current.bars[7].time;
    input.baseline.markets[0].quotes.push(researchQuote(later + 1.1, "102.49", "102.50"),
      researchQuote(later + 2, "102.49", "102.50"), researchQuote(later + 3, "104", "104.01"));
    const group = breakout(input);
    const row = group.sessions[0];
    expect(row.control.levels).toMatchObject({ low: 80, width: 22 });
    expect(row.signal).toMatchObject({ status: "SIGNAL_SELECTED", signal: { barEndTime: RESEARCH_OPEN + 2100, close: 102.3 } });
    expect(row.signal.evaluations).toHaveLength(1);
    expect(row).toMatchObject({ stage: "ADMISSION", reason: "STOP_DISTANCE_TOO_WIDE",
      entry: { status: "REJECTED", plan: null }, execution: null });
    expect(group.summary).toMatchObject({ selectedSignals: 1, executedTrades: 0, completedTrades: 0, losses: 0 });
    expect(group.comparison).toEqual({ bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 1 });
    const prefix = structuredClone(input);
    prefix.baseline.history.sessions.at(-1)!.bars = current.bars.slice(0, 7);
    expect(breakout(prefix).sessions[0].control).toEqual(row.control);
    // Prove that the second breakout is genuinely feasible when the first never qualifies.
    const withoutFirst = structuredClone(input);
    withoutFirst.baseline.history.sessions.at(-1)!.bars[6].volume = 299;
    const replacement = breakout(withoutFirst).sessions[0];
    expect(replacement.signal.signal?.barEndTime).toBe(later);
    expect(replacement.execution?.status).toBe("CLOSED");
  });

  it.each(["calendar", "missing-slot", "late-publication"])("retains B history failure %s without manufacturing a signal or loss", failure => {
    const input = breakoutFixture();
    if (failure === "calendar") input.baseline.history.sessions.at(-1)!.priorSessionDates = undefined;
    if (failure === "missing-slot") input.baseline.history.sessions[0].bars.splice(6, 1);
    if (failure === "late-publication") input.baseline.history.sessions[0].bars[6].receivedTime = RESEARCH_OPEN + 2102;
    const group = breakout(input);
    const row = group.sessions[0];
    expect(row.signal.signal).toBeNull();
    expect(row.signal.evaluations[0].rejections).toContain("VOLUME_BASELINE_UNAVAILABLE");
    expect(row.signal.evaluations[0].volumeBaseline?.reason).toBe(failure === "calendar" ? "CALENDAR_UNAVAILABLE"
      : failure === "missing-slot" ? "HISTORY_SLOT_MISSING" : "REFERENCE_UNAVAILABLE_AT_DECISION");
    expect(row).toMatchObject({ stage: "NO_SIGNAL", entry: null, execution: null });
    expect(group.summary).toMatchObject({ selectedSignals: 0, executedTrades: 0, completedTrades: 0, losses: 0, completedNetPnl: "0" });
  });

  it.each(["PAE-R", "PAE-B"])("evaluates an empty selected population honestly for %s", variant => {
    const input = experimentFixture();
    input.baseline.candidate.variant = variant;
    input.baseline.stage = "VALIDATION";
    const report = replayPaeExperiments(input);
    const origin = variant === "PAE-R" ? "NO_PRESSURE_SUPPORT" : "ORDINARY_BREAKOUT";
    const group = report.controls.find(row => row.origin === origin)!;
    expect(group).toMatchObject({ status: "EVALUATED", sessions: [],
      summary: { selectedSignals: 0, qualifiedLevelWindows: 0, executedTrades: 0, completedTrades: 0,
        completedNetPnl: "0", completedFees: "0", winRate: null },
      comparison: { bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 0 } });
    expect(report.controls.find(row => row.origin !== origin)).toMatchObject({ status: "NOT_APPLICABLE", sessions: [], summary: null, comparison: null });
    expect(report).toMatchObject({ controlSoftwareCompleted: true, controlsCompleted: false, promotionEligible: false });
  });

  it.each(["PAE-R", "PAE-B"])("keeps controls empty when all valid history is withheld from %s evaluation", variant => {
    const input = experimentFixture();
    input.baseline.candidate.variant = variant;
    const current = input.baseline.history.sessions[0];
    const openTime = Date.parse("2026-05-01T13:30:00Z") / 1000;
    const shift = openTime - current.session.openTime;
    current.session = { ...current.session, sessionDate: "2026-05-01", openTime, closeTime: openTime + 23400 };
    current.bars = current.bars.map(bar => ({ ...bar, time: bar.time + shift, receivedTime: bar.receivedTime + shift }));
    input.baseline.markets = [];
    const report = replayPaeExperiments(input);
    expect(report.baseline.historySource).toBeNull();
    expect(report.warnings).toContain("NO_HISTORY_BEFORE_EVALUATION_END");
    const group = report.controls.find(row => row.status === "EVALUATED")!;
    expect(group).toMatchObject({ sessions: [], summary: { sessions: 0, qualifiedLevelWindows: 0,
      selectedSignals: 0, executedTrades: 0, completedTrades: 0, completedNetPnl: "0", completedFees: "0" },
      comparison: { bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 0 } });
    expect(report).toMatchObject({ controlSoftwareCompleted: true, controlsCompleted: false, finalTestEvaluated: false });
  });

  it("serializes the genuine B control execution and honest comparison through the CLI", async () => {
    const input = breakoutFixture();
    input.baseline.config.fees.buy.fixed = "0.5";
    input.baseline.config.fees.sell.fixed = "0.5";
    const cli = await runPaeExperimentsCli(["--input=synthetic.json"], async () => JSON.stringify(input));
    expect(cli.code).toBe(0);
    expect(cli.stderr).toBe("");
    const output = JSON.parse(cli.stdout);
    expect(output.inputSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(output.report).toEqual(replayPaeExperiments(input));
    expect(output.report.controls.find((row: { origin: string }) => row.origin === "ORDINARY_BREAKOUT"))
      .toMatchObject({ status: "EVALUATED", summary: { completedTrades: 1, completedFees: "1" },
        comparison: { bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 1, neitherExecuted: 0 } });
  });

  it("retains report but exits nonzero when a control detects a later candle defect", async () => {
    const input = experimentFixture(); input.baseline.candidate.variant = "PAE-B";
    input.baseline.history.sessions[0].bars[29].low = 0;
    const cli = await runPaeExperimentsCli(["--input=synthetic.json"], async () => JSON.stringify(input));
    expect(cli.code).toBe(2);
    expect(JSON.parse(cli.stdout).report.controls.find((row: { origin: string }) => row.origin === "ORDINARY_BREAKOUT").sessions[0].signal.status).toBe("CANCELLED");
  });
});
