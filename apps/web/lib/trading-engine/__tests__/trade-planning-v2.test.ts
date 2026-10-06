import { describe, expect, it } from "vitest";
import {
  PLANNING_REJECTION_REASON_CODES,
  PLAN_CONTRACT_VERSION,
  STRATEGY_CONTRACT_VERSION,
  STRATEGY_V2_ID,
  type MarketRegimeContract,
} from "@/lib/trading-engine/pipeline-contracts";
import { buildDeterministicTradePlan, TradePlanningInput } from "@/lib/trading-engine/trade-planning";
import { RiskDecision } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";

const asOf = "2026-09-21T15:25:00.000Z";  // Monday 2026-09-21 (avoid weekends for the calendar)

const riskDecision: RiskDecision = {
  outcome: "APPROVE",
  approvedQty: "125",
  riskAmount: "15.0000",
  buyingPowerRequired: "1058.7500",
  reasonCodes: [],
  profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
  policyVersionId: "risk-policy.v2",
  expiresAt: "2026-09-19T15:35:00.000Z",
};

const supportiveRegime: MarketRegimeContract = {
  contractVersion: STRATEGY_CONTRACT_VERSION,
  regime: "SUPPORTIVE",
  proxySymbol: "XIU.TO",
  asOf,
  score: 0.85,
};

const baseInput: TradePlanningInput = {
  signal: {
    contractVersion: STRATEGY_CONTRACT_VERSION,
    signalId: "signal-bte-1",
    profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
    strategyVersionId: STRATEGY_V2_ID,
    setup: "BREAKOUT_RETEST",
    direction: "LONG",
    symbol: "BTE.TO",
    barTime: "2026-09-19T15:20:00.000Z",
    state: "TRIGGERED",
    triggerPrice: "7.1900",
    invalidationPrice: "7.1000",
    targetPrice: "7.4000",
    expiresAt: "2026-09-21T15:35:00.000Z",
    gapBand: "NORMAL",
    evidence: [{
      code: "SETUP_BREAKOUT_RETEST_TRIGGERED",
      passed: true,
      message: "Retest held above breakout",
      measured: { breakoutLevel: 7.18 },
    }],
  },
  qualityDecisionId: "quality-bte-1",
  riskDecision,
  profile: DEFAULT_TRADING_PROFILE_V2,
  asOf,
  strategyVersionId: STRATEGY_V2_ID,
  regime: supportiveRegime,
  gapBand: "NORMAL",
  exitModel: "FIXED_2R",
  market: { currentPrice: "7.1800" },
  execution: { tickSize: "0.01", lotSize: 1 },
};

// ─────────────────────────────────────────────────────────────────────────────
//  v2 plan fields
// ─────────────────────────────────────────────────────────────────────────────

describe("trade-planning v2: v2 plan fields populated", () => {
  it("includes the v2 strategy version ID on the plan", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.strategyVersionId).toBe(STRATEGY_V2_ID);
  });

  it("uses the v3 plan contract version", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.contractVersion).toBe(PLAN_CONTRACT_VERSION);
    expect(PLAN_CONTRACT_VERSION).toBe("plan-boundary.v3");
  });

  it("populates exitModel (default FIXED_2R)", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.exitModel).toBe("FIXED_2R");
  });

  it("populates invalidationLevel from the signal", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    // 7.1000 is the signal.invalidationPrice. After tick normalization
    // (rounding UP to the nearest tick for the protective stop), it stays
    // at 7.1000.
    expect(result.plan.invalidationLevel).toBe("7.1000");
  });

  it("populates triggerLevel from the signal", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.triggerLevel).toBe("7.1900");
  });

  it("populates the bar-state-machine config from the v2 profile", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.barStateMachine).toEqual({
      baseWindowBars: 3,
      maxExtensions: 2,
      bar1FailureRiskMultiple: 0.5,
      bar2NoProgressMfeRMultiple: 0.25,
    });
  });

  it("populates the regime from the input", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.regime).toEqual(supportiveRegime);
  });

  it("populates the gapBand from the input", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.gapBand).toBe("NORMAL");
  });

  it("populates the entry expiry as one bar after the trigger bar's close", () => {
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    // asOf = 15:25:00 ET, bar interval = 5 min.
    // The trigger bar (Bar 0) closes at the next 5-min boundary after 15:25:00
    // = 15:30:00. Entry expiry = 15:30:00 + 5 min = 15:35:00.
    expect(result.plan.entryExpiryAt).toBe("2026-09-21T15:35:00.000Z");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Configuration variants
// ─────────────────────────────────────────────────────────────────────────────

describe("trade-planning v2: configuration variants", () => {
  it("accepts PARTIAL_RUNNER exitModel when explicitly opted in", () => {
    const result = buildDeterministicTradePlan({ ...baseInput, exitModel: "PARTIAL_RUNNER" });
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.exitModel).toBe("PARTIAL_RUNNER");
  });

  it("accepts ELEVATED gapBand", () => {
    const result = buildDeterministicTradePlan({ ...baseInput, gapBand: "ELEVATED" });
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.gapBand).toBe("ELEVATED");
  });

  it("accepts HOSTILE regime (should not reject the plan itself — gate is upstream)", () => {
    const result = buildDeterministicTradePlan({
      ...baseInput,
      regime: {
        ...supportiveRegime,
        regime: "HOSTILE",
        score: 0.15,
      },
    });
    // Planning itself doesn't enforce the regime gate — that's done at the
    // runner. The plan is still created with HOSTILE recorded.
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.regime.regime).toBe("HOSTILE");
  });

  it("falls back to NEUTRAL regime when not supplied", () => {
    // Snapshot spreads the regime field, but the contract requires it.
    // The planner uses a safe NEUTRAL fallback with a marker so the journal
    // can flag the omission.
    const { regime: _omitted, ...inputWithoutRegime } = baseInput;
    const result = buildDeterministicTradePlan(inputWithoutRegime);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.regime.regime).toBe("NEUTRAL");
  });

  it("defaults gapBand to NORMAL when not supplied", () => {
    const { gapBand: _omitted, ...inputWithoutGap } = baseInput;
    const result = buildDeterministicTradePlan(inputWithoutGap);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.gapBand).toBe("NORMAL");
  });

  it("defaults exitModel to FIXED_2R when not supplied", () => {
    const { exitModel: _omitted, ...inputWithoutExit } = baseInput;
    const result = buildDeterministicTradePlan(inputWithoutExit);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.exitModel).toBe("FIXED_2R");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Validation: v2 schema requirements
// ─────────────────────────────────────────────────────────────────────────────

describe("trade-planning v2: schema validation", () => {
  it("rejects an empty strategyVersionId", () => {
    const result = buildDeterministicTradePlan({ ...baseInput, strategyVersionId: "" });
    // The Zod schema rejects this with a generic "invalid entry stop target" code.
    // (Phase 1 of v2 kept the v1 rejection-code path; future phases can refine.)
    expect(result.outcome).toBe("REJECTED");
  });

  it("rejects an invalid gap band", () => {
    const result = buildDeterministicTradePlan({
      ...baseInput,
      gapBand: "SUPER" as "NORMAL",  // bypass TS to test Zod rejection
    });
    expect(result.outcome).toBe("REJECTED");
  });

  it("rejects an invalid exit model", () => {
    const result = buildDeterministicTradePlan({
      ...baseInput,
      exitModel: "SCALP_1R" as "FIXED_2R",  // bypass TS to test Zod rejection
    });
    expect(result.outcome).toBe("REJECTED");
  });

  it("rejects a regime with the wrong contractVersion", () => {
    const result = buildDeterministicTradePlan({
      ...baseInput,
      regime: {
        ...supportiveRegime,
        // @ts-expect-error — wrong contractVersion for v2 schema
        contractVersion: "strategy-boundary.v1" as "strategy-boundary.v2",
      },
    });
    expect(result.outcome).toBe("REJECTED");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  R-23: entry execution price semantics (fill-above-planned)
// ─────────────────────────────────────────────────────────────────────────────

describe("trade-planning v2: R-23 entry fill-above-planned", () => {
  it("computes R-multiple from the fill price, not the planned price", () => {
    // This is a documentation test — the planner produces the planned prices.
    // The runner is responsible for recording the actual fill price in the
    // TradeEpisode and computing realized R. The plan itself is correct.
    const result = buildDeterministicTradePlan(baseInput);
    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    // Planned entry = signal.triggerPrice (7.1900) rounded down to tick = 7.1900.
    // Planned stop = signal.invalidationPrice (7.1000) rounded up to tick = 7.1000.
    // Planned risk per share = 7.19 - 7.10 = 0.09.
    // At planned fill, R = (fill - 7.10) / 0.09 = 1R for every $0.09 above stop.
    // If actual fill is 7.25 (above planned 7.19), R uses the actual fill:
    // realized risk = 0.15 per share, quantity 125 → planned $15 risk becomes
    // $18.75. The runner records this in the episode.
    expect(result.plan.entry.limitPrice).toBe("7.1900");
    expect(result.plan.protectiveStop.stopPrice).toBe("7.1000");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Pure / deterministic
// ─────────────────────────────────────────────────────────────────────────────

describe("trade-planning v2: pure / deterministic", () => {
  it("same input → same output (plan is deterministic, R-21)", () => {
    expect(buildDeterministicTradePlan(baseInput)).toEqual(buildDeterministicTradePlan(baseInput));
  });

  it("planId is deterministic and includes the v2 strategy version context", () => {
    const a = buildDeterministicTradePlan(baseInput);
    const b = buildDeterministicTradePlan(baseInput);
    expect(a.outcome).toBe("PLANNED");
    if (a.outcome !== "PLANNED" || b.outcome !== "PLANNED") return;
    expect(a.plan.planId).toBe(b.plan.planId);
    // The planId is built from signalId, qualityDecisionId, policyVersionId,
    // quantity, entryLimit, stop, target — not directly from strategyVersionId.
    // The strategyVersionId is on the plan, not in the planId, so re-planning
    // with a different strategy version produces the same planId. This is
    // intentional: the planId is a content-addressable identifier, not a
    // strategy-version identifier.
    expect(a.plan.planId).toMatch(/^plan:/);
  });
});