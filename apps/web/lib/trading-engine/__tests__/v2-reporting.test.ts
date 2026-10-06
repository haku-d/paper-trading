import { describe, expect, it } from "vitest";
import { buildV2DailyReport, type V2DailyReportInput } from "@/lib/trading-engine/v2-reporting";
import type { ReplayTrade } from "@/lib/trading-engine/walk-forward-replay";

// ─────────────────────────────────────────────────────────────────────────────
//  Fixtures
// ─────────────────────────────────────────────────────────────────────────────

function trade(overrides: Partial<ReplayTrade> & { id: string }): ReplayTrade {
  return {
    setup: "BREAKOUT_RETEST",
    regime: "SUPPORTIVE",
    gapBand: "NORMAL",
    exitReason: "TARGET",
    rMultiple: 1.5,
    pnlDollars: 22.5,
    holdingBars: 3,
    slippageBps: 5,
    ...overrides,
  };
}

function baseInput(overrides: Partial<V2DailyReportInput> = {}): V2DailyReportInput {
  return {
    sessionDate: "2026-09-21",
    trades: [
      trade({ id: "1", rMultiple: 2, pnlDollars: 30, exitReason: "TARGET" }),
      trade({ id: "2", rMultiple: -1, pnlDollars: -15, exitReason: "STOP" }),
      trade({ id: "3", rMultiple: 1.5, pnlDollars: 22.5, exitReason: "TARGET" }),
    ],
    rejectedTriggers: [],
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  buildV2DailyReport
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-reporting: buildV2DailyReport", () => {
  it("computes the overall aggregate", () => {
    const report = buildV2DailyReport(baseInput());
    expect(report.aggregate.tradeCount).toBe(3);
    expect(report.aggregate.expectancyInR).toBeCloseTo(0.833, 2);
  });

  it("classifies POSITIVE_DAY when expectancy > 0.05R and win rate > 40%", () => {
    const report = buildV2DailyReport(baseInput());
    expect(report.verdict).toBe("POSITIVE_DAY");
  });

  it("classifies NO_TRADES when there are no trades", () => {
    const report = buildV2DailyReport(baseInput({ trades: [] }));
    expect(report.verdict).toBe("NO_TRADES");
  });

  it("classifies NEGATIVE_DAY when expectancy < -0.05R", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", rMultiple: -1 }),
        trade({ id: "2", rMultiple: -1 }),
        trade({ id: "3", rMultiple: -1 }),
      ],
    }));
    expect(report.verdict).toBe("NEGATIVE_DAY");
  });

  it("classifies NEUTRAL_DAY when expectancy in [-0.05, 0.05]", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", rMultiple: 0.5 }),
        trade({ id: "2", rMultiple: -0.5 }),
      ],
    }));
    expect(report.verdict).toBe("NEUTRAL_DAY");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Per-bucket breakdowns
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-reporting: per-bucket breakdowns", () => {
  it("perSetup aggregates by setup type", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", setup: "BREAKOUT" }),
        trade({ id: "2", setup: "BREAKOUT" }),
        trade({ id: "3", setup: "VWAP_RECLAIM" }),
      ],
    }));
    expect(report.perSetup.BREAKOUT.tradeCount).toBe(2);
    expect(report.perSetup.VWAP_RECLAIM.tradeCount).toBe(1);
    expect(report.perSetup.BREAKOUT_RETEST.tradeCount).toBe(0);
  });

  it("perRegime aggregates by market regime", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", regime: "SUPPORTIVE" }),
        trade({ id: "2", regime: "NEUTRAL" }),
        trade({ id: "3", regime: "NEUTRAL" }),
      ],
    }));
    expect(report.perRegime.SUPPORTIVE.tradeCount).toBe(1);
    expect(report.perRegime.NEUTRAL.tradeCount).toBe(2);
    expect(report.perRegime.HOSTILE.tradeCount).toBe(0);
  });

  it("perGapBand aggregates by gap band", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", gapBand: "NORMAL" }),
        trade({ id: "2", gapBand: "ELEVATED" }),
        trade({ id: "3", gapBand: "ELEVATED" }),
      ],
    }));
    expect(report.perGapBand.NORMAL.tradeCount).toBe(1);
    expect(report.perGapBand.ELEVATED.tradeCount).toBe(2);
    expect(report.perGapBand.EXCLUDED.tradeCount).toBe(0);
  });

  it("perExitReason counts by exit reason", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", exitReason: "TARGET" }),
        trade({ id: "2", exitReason: "TARGET" }),
        trade({ id: "3", exitReason: "STOP" }),
        trade({ id: "4", exitReason: "BAR_1" }),
      ],
    }));
    expect(report.perExitReason.TARGET).toBe(2);
    expect(report.perExitReason.STOP).toBe(1);
    expect(report.perExitReason.BAR_1).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Rejected-trigger cohort
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-reporting: rejected-trigger cohort (R-28)", () => {
  it("returns zero metrics when no rejections", () => {
    const report = buildV2DailyReport(baseInput({ rejectedTriggers: [] }));
    expect(report.rejectedTriggerCohort.totalRejections).toBe(0);
    expect(report.rejectedTriggerCohort.pctReached1R).toBe(0);
    expect(report.rejectedTriggerCohort.gatesPotentiallyTooStrict).toBe(false);
  });

  it("counts rejections that reached +1R", () => {
    const report = buildV2DailyReport(baseInput({
      rejectedTriggers: [
        { outcome1RReached: true, outcome2RReached: false, outcomeFinalCloseR: 0.5 },
        { outcome1RReached: true, outcome2RReached: true, outcomeFinalCloseR: 1.5 },
        { outcome1RReached: false, outcome2RReached: false, outcomeFinalCloseR: -0.5 },
      ],
    }));
    expect(report.rejectedTriggerCohort.totalRejections).toBe(3);
    expect(report.rejectedTriggerCohort.pctReached1R).toBeCloseTo(2 / 3, 3);
    expect(report.rejectedTriggerCohort.pctReached2R).toBeCloseTo(1 / 3, 3);
    expect(report.rejectedTriggerCohort.avgFinalCloseR).toBeCloseTo(0.5, 3);
  });

  it("flags gatesPotentiallyTooStrict when rejected cohort outperforms executed", () => {
    // 100% of rejections reached +1R, but only 50% of executed did
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", rMultiple: 1.5 }),  // +1R
        trade({ id: "2", rMultiple: -0.5 }),  // no +1R
      ],
      rejectedTriggers: [
        { outcome1RReached: true, outcome2RReached: false, outcomeFinalCloseR: 0.5 },
        { outcome1RReached: true, outcome2RReached: false, outcomeFinalCloseR: 0.5 },
      ],
    }));
    expect(report.rejectedTriggerCohort.gatesPotentiallyTooStrict).toBe(true);
  });

  it("does NOT flag gatesPotentiallyTooStrict when rejection cohort underperforms", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", rMultiple: 1.5 }),
        trade({ id: "2", rMultiple: 1.5 }),
        trade({ id: "3", rMultiple: 1.5 }),
        trade({ id: "4", rMultiple: 1.5 }),
      ],
      rejectedTriggers: [
        { outcome1RReached: false, outcome2RReached: false, outcomeFinalCloseR: -0.5 },
        { outcome1RReached: false, outcome2RReached: false, outcomeFinalCloseR: -0.5 },
      ],
    }));
    expect(report.rejectedTriggerCohort.gatesPotentiallyTooStrict).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Secondary metrics (§31)
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-reporting: secondary metrics (§31)", () => {
  it("returns zeros when no trades", () => {
    const report = buildV2DailyReport(baseInput({ trades: [] }));
    expect(report.secondaryMetrics.maeInR).toBe(0);
    expect(report.secondaryMetrics.mfeInR).toBe(0);
  });

  it("computes MAE/MFE averages and medians when supplied", () => {
    const report = buildV2DailyReport(baseInput({
      maeMfePerTrade: [
        { tradeId: "1", maeInR: 0.3, mfeInR: 1.5 },
        { tradeId: "2", maeInR: 0.5, mfeInR: 0.8 },
        { tradeId: "3", maeInR: 0.4, mfeInR: 2.0 },
      ],
    }));
    expect(report.secondaryMetrics.maeInR).toBeCloseTo(0.4, 3);
    expect(report.secondaryMetrics.mfeInR).toBeCloseTo(1.433, 2);
  });

  it("computes % reaching +1R/+2R within 3 bars", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", rMultiple: 1.5 }),
        trade({ id: "2", rMultiple: 2.5 }),
        trade({ id: "3", rMultiple: 0.3 }),
        trade({ id: "4", rMultiple: -1 }),
      ],
    }));
    expect(report.secondaryMetrics.pctReached1RWithin3Bars).toBe(0.5);  // 2 of 4
    expect(report.secondaryMetrics.pctReached2RWithin3Bars).toBe(0.25);  // 1 of 4
  });

  it("computes % closed by time stop and % invalidated at Bar 1", () => {
    const report = buildV2DailyReport(baseInput({
      trades: [
        trade({ id: "1", exitReason: "BAR_5" }),
        trade({ id: "2", exitReason: "TIME_STOP" }),
        trade({ id: "3", exitReason: "BAR_1" }),
        trade({ id: "4", exitReason: "TARGET" }),
      ],
    }));
    expect(report.secondaryMetrics.pctClosedByTimeStop).toBe(0.5);  // 2 of 4
    expect(report.secondaryMetrics.pctInvalidatedBar1).toBe(0.25);  // 1 of 4
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Pure / deterministic
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-reporting: pure / deterministic", () => {
  it("same input → same output", () => {
    const a = buildV2DailyReport(baseInput());
    const b = buildV2DailyReport(baseInput());
    expect(a).toEqual(b);
  });

  it("result is frozen", () => {
    const report = buildV2DailyReport(baseInput());
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.aggregate)).toBe(true);
    expect(Object.isFrozen(report.perSetup)).toBe(true);
    expect(Object.isFrozen(report.perRegime)).toBe(true);
    expect(Object.isFrozen(report.perGapBand)).toBe(true);
    expect(Object.isFrozen(report.perExitReason)).toBe(true);
    expect(Object.isFrozen(report.rejectedTriggerCohort)).toBe(true);
    expect(Object.isFrozen(report.secondaryMetrics)).toBe(true);
  });
});