import { describe, expect, it } from "vitest";
import {
  classifyGap,
  computeGapPct,
  DEFAULT_GAP_CLASSIFIER_CONFIG,
  evaluateElevatedScoreGate,
  type GapInput,
} from "@/lib/trading-engine/gap-classifier";

// ─────────────────────────────────────────────────────────────────────────────
//  §5.1 computeGapPct
// ─────────────────────────────────────────────────────────────────────────────

describe("gap-classifier: §5.1 computeGapPct", () => {
  it("computes signed gap percent correctly", () => {
    expect(computeGapPct({ todayOpen: 10.5, priorClose: 10.0 })).toBe(5);
    expect(computeGapPct({ todayOpen: 9.5, priorClose: 10.0 })).toBe(-5);
    expect(computeGapPct({ todayOpen: 10.0, priorClose: 10.0 })).toBe(0);
  });

  it("returns null for non-positive prior close", () => {
    expect(computeGapPct({ todayOpen: 5, priorClose: 0 })).toBeNull();
    expect(computeGapPct({ todayOpen: 5, priorClose: -10 })).toBeNull();
  });

  it("handles fractional values", () => {
    // 10.5 / 10.0 - 1 = 0.05 = 5%
    expect(computeGapPct({ todayOpen: 10.50, priorClose: 10.00 })).toBeCloseTo(5, 6);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  §5.2 classifyGap
// ─────────────────────────────────────────────────────────────────────────────

describe("gap-classifier: §5.2 classifyGap (default config)", () => {
  const base: GapInput = { todayOpen: 100, priorClose: 100 };

  it("NORMAL when |gap| < 3%", () => {
    // +1% gap
    const decision = classifyGap({ todayOpen: 101, priorClose: 100 });
    expect(decision.band).toBe("NORMAL");
    expect(decision.allowed).toBe(true);
    expect(decision.requiredScoreIfElevated).toBeNull();
    expect(decision.gapPct).toBeCloseTo(1, 6);
    expect(decision.absoluteGapPct).toBeCloseTo(1, 6);
  });

  it("NORMAL when gap is exactly 0", () => {
    const decision = classifyGap(base);
    expect(decision.band).toBe("NORMAL");
    expect(decision.gapPct).toBe(0);
  });

  it("NORMAL when gap is negative (gap-down < 3%)", () => {
    // -2% gap
    const decision = classifyGap({ todayOpen: 98, priorClose: 100 });
    expect(decision.band).toBe("NORMAL");
    expect(decision.allowed).toBe(true);
  });

  it("NORMAL when |gap| = 2.99% (just below 3% threshold)", () => {
    const decision = classifyGap({ todayOpen: 102.99, priorClose: 100 });
    expect(decision.band).toBe("NORMAL");
  });

  it("ELEVATED when |gap| = 3% (lower boundary inclusive)", () => {
    const decision = classifyGap({ todayOpen: 103, priorClose: 100 });
    expect(decision.band).toBe("ELEVATED");
    expect(decision.allowed).toBe(true);
    expect(decision.absoluteGapPct).toBeCloseTo(3, 6);
  });

  it("ELEVATED when |gap| = 5% (R-15 example)", () => {
    const decision = classifyGap({ todayOpen: 105, priorClose: 100 });
    expect(decision.band).toBe("ELEVATED");
    expect(decision.allowed).toBe(true);
    expect(decision.gapPct).toBeCloseTo(5, 6);
  });

  it("ELEVATED when |gap| = 8% (upper boundary inclusive)", () => {
    const decision = classifyGap({ todayOpen: 108, priorClose: 100 });
    expect(decision.band).toBe("ELEVATED");
    expect(decision.allowed).toBe(true);
  });

  it("ELEVATED when |gap| is negative (gap-down of 5%)", () => {
    // -5% gap (down 5%)
    const decision = classifyGap({ todayOpen: 95, priorClose: 100 });
    expect(decision.band).toBe("ELEVATED");
    expect(decision.allowed).toBe(true);
  });

  it("EXCLUDED when |gap| = 8.01% (just above 8% threshold)", () => {
    const decision = classifyGap({ todayOpen: 108.01, priorClose: 100 });
    expect(decision.band).toBe("EXCLUDED");
    expect(decision.allowed).toBe(false);
  });

  it("EXCLUDED when |gap| = 9% (R-15 example)", () => {
    const decision = classifyGap({ todayOpen: 109, priorClose: 100 });
    expect(decision.band).toBe("EXCLUDED");
    expect(decision.allowed).toBe(false);
  });

  it("EXCLUDED when |gap| is negative (gap-down of 10%)", () => {
    const decision = classifyGap({ todayOpen: 90, priorClose: 100 });
    expect(decision.band).toBe("EXCLUDED");
    expect(decision.allowed).toBe(false);
  });

  it("returns null-prior-close fallback to NORMAL (allowed, with note)", () => {
    const decision = classifyGap({ todayOpen: 100, priorClose: 0 });
    expect(decision.band).toBe("NORMAL");
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toMatch(/non-positive/);
  });
});

describe("gap-classifier: §5.2 classifyGap (custom config)", () => {
  it("honors custom elevatedMinPct", () => {
    // With elevatedMinPct = 5%, a 4% gap should be NORMAL
    const decision = classifyGap({
      todayOpen: 104,
      priorClose: 100,
      config: { ...DEFAULT_GAP_CLASSIFIER_CONFIG, elevatedMinPct: 5.0 },
    });
    expect(decision.band).toBe("NORMAL");
  });

  it("honors custom exclusionPct", () => {
    // With exclusionPct = 5%, a 6% gap should be EXCLUDED
    const decision = classifyGap({
      todayOpen: 106,
      priorClose: 100,
      config: { ...DEFAULT_GAP_CLASSIFIER_CONFIG, exclusionPct: 5.0 },
    });
    expect(decision.band).toBe("EXCLUDED");
    expect(decision.allowed).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  R-15 elevated-score gate
// ─────────────────────────────────────────────────────────────────────────────

describe("gap-classifier: R-15 evaluateElevatedScoreGate", () => {
  it("returns OK for NORMAL band (gate trivially passes)", () => {
    const result = evaluateElevatedScoreGate({ band: "NORMAL", candidateScore: 50, minScoreSupportive: 75 });
    expect(result.passes).toBe(true);
    expect(result.requiredScore).toBe(0);
    expect(result.reasonCode).toBe("GAP_ELEVATED_SCORE_OK");
  });

  it("returns OK for EXCLUDED band (caller should not invoke, but trivially OK)", () => {
    const result = evaluateElevatedScoreGate({ band: "EXCLUDED", candidateScore: 100, minScoreSupportive: 75 });
    expect(result.passes).toBe(true);
    expect(result.reasonCode).toBe("GAP_ELEVATED_SCORE_OK");
  });

  it("ELEVATED + score = 80 → PASSES (75 + 5 default premium)", () => {
    const result = evaluateElevatedScoreGate({ band: "ELEVATED", candidateScore: 80, minScoreSupportive: 75 });
    expect(result.passes).toBe(true);
    expect(result.requiredScore).toBe(80);
    expect(result.reasonCode).toBe("GAP_ELEVATED_SCORE_OK");
  });

  it("ELEVATED + score = 75 (SUPPORTIVE min) → FAILS (need 80)", () => {
    const result = evaluateElevatedScoreGate({ band: "ELEVATED", candidateScore: 75, minScoreSupportive: 75 });
    expect(result.passes).toBe(false);
    expect(result.requiredScore).toBe(80);
    expect(result.reasonCode).toBe("GAP_ELEVATED_SCORE_BELOW_REQUIRED");
  });

  it("ELEVATED + score = 78 → FAILS (need 80, R-15 example)", () => {
    const result = evaluateElevatedScoreGate({ band: "ELEVATED", candidateScore: 78, minScoreSupportive: 75 });
    expect(result.passes).toBe(false);
    expect(result.reasonCode).toBe("GAP_ELEVATED_SCORE_BELOW_REQUIRED");
  });

  it("ELEVATED + score = 82 → PASSES (R-15 example)", () => {
    const result = evaluateElevatedScoreGate({ band: "ELEVATED", candidateScore: 82, minScoreSupportive: 75 });
    expect(result.passes).toBe(true);
    expect(result.reasonCode).toBe("GAP_ELEVATED_SCORE_OK");
  });

  it("honors custom elevatedScorePremium", () => {
    const result = evaluateElevatedScoreGate({
      band: "ELEVATED",
      candidateScore: 85,
      minScoreSupportive: 75,
      config: { ...DEFAULT_GAP_CLASSIFIER_CONFIG, elevatedScorePremium: 10 },
    });
    expect(result.requiredScore).toBe(85);
    expect(result.passes).toBe(true);
  });

  it("honors custom minScoreSupportive (NEUTRAL regime)", () => {
    // If regime is NEUTRAL, runner passes minScoreSupportive=80; elevated premium still adds 5
    const result = evaluateElevatedScoreGate({ band: "ELEVATED", candidateScore: 84, minScoreSupportive: 80 });
    expect(result.requiredScore).toBe(85);
    expect(result.passes).toBe(false);  // 84 < 85
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Pure / deterministic
// ─────────────────────────────────────────────────────────────────────────────

describe("gap-classifier: pure / deterministic", () => {
  it("same input → same output", () => {
    const input: GapInput = { todayOpen: 105, priorClose: 100 };
    const a = classifyGap(input);
    const b = classifyGap(input);
    expect(a).toEqual(b);
  });

  it("decisions are frozen", () => {
    const decision = classifyGap({ todayOpen: 105, priorClose: 100 });
    expect(Object.isFrozen(decision)).toBe(true);
  });

  it("exposes default config matching v2 §28", () => {
    expect(DEFAULT_GAP_CLASSIFIER_CONFIG).toEqual({
      elevatedMinPct: 3.0,
      elevatedMaxPct: 8.0,
      exclusionPct: 8.0,
      elevatedScorePremium: 5,
    });
  });
});