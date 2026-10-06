import { describe, expect, it } from "vitest";
import {
  BAR_STATES,
  decideBarAction,
  DEFAULT_BAR_STATE_MACHINE_CONFIG,
  evaluateContinuationGate,
  type BarExitReason,
  type BarState,
  type BarStateMachineConfig,
  type ExternalExits,
  type StateMachineBar,
  type TradeStateSnapshot,
} from "@/lib/trading-engine/bar-state-machine";

// ─────────────────────────────────────────────────────────────────────────────
//  Fixtures
// ─────────────────────────────────────────────────────────────────────────────

const ENTRY = 8.47;
const STOP = 8.35; // R per share = 0.12
const TARGET = 8.71; // 2R
const INVALIDATION = 8.36;
const TRIGGER_LEVEL = 8.40;
const R_PER_SHARE = ENTRY - STOP;

function emptyExits(): ExternalExits {
  return { protectiveStopFired: false, targetReached: false, endOfDayForced: false };
}

function defaultConfig(): BarStateMachineConfig {
  return { ...DEFAULT_BAR_STATE_MACHINE_CONFIG };
}

/** Build a bar from a close. */
function bar(close: number, low: number = close, high: number = close, open: number = close): StateMachineBar {
  return { time: 1716148800, open, high, low, close, volume: 1000 };
}

function defaultTradeState(overrides: Partial<TradeStateSnapshot> = {}): TradeStateSnapshot {
  return {
    entryFillPrice: ENTRY,
    stopPrice: STOP,
    targetPrice: TARGET,
    invalidationLevel: INVALIDATION,
    triggerLevel: TRIGGER_LEVEL,
    mfeInR: 0,
    maeInR: 0,
    extensionsUsed: 0,
    currentBarIndex: 1,
    vwap: 8.45,
    setupRequiresVwapSupport: false,
    ...overrides,
  };
}

const ENTRY_MINUS_HALF_R = ENTRY - 0.5 * R_PER_SHARE; // 8.41

// ─────────────────────────────────────────────────────────────────────────────
//  Public surface
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: public surface", () => {
  it("exposes the six bar states", () => {
    expect(BAR_STATES).toEqual(["BAR_0", "BAR_1", "BAR_2", "BAR_3", "BAR_4", "BAR_5"]);
  });

  it("exposes default config matching v2 §28", () => {
    expect(DEFAULT_BAR_STATE_MACHINE_CONFIG).toEqual({
      baseWindowBars: 3,
      maxExtensions: 2,
      bar1FailureRiskMultiple: 0.5,
      bar2NoProgressMfeRMultiple: 0.25,
      continuationHeadroomMinRMultiple: 0.5,
      continuationHeadroomMinCurrentR: 1.5,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  §19.1 Bar 1 logic
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: §19.1 Bar 1", () => {
  it("HOLDS when close is above all failure thresholds", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("HOLD");
    expect(action.kind === "HOLD" && action.barState).toBe("BAR_1");
  });

  it("EXITS with BAR_1_FAILURE_SETUP_INVALIDATION when close ≤ invalidation", () => {
    const action = decideBarAction({
      currentBar: bar(8.35),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_1_FAILURE_SETUP_INVALIDATION");
    }
  });

  it("EXITS with BAR_1_FAILURE_RISK_MULTIPLE when close ≤ entry - 0.50R but > invalidation (R-14 priority)", () => {
    const action = decideBarAction({
      currentBar: bar(8.40), // > 8.36 invalidation, but ≤ 8.41 entry - 0.5R
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_1_FAILURE_RISK_MULTIPLE");
    }
  });

  it("R-14: when both invalidation AND 0.5R fire, structural invalidation wins", () => {
    // 8.34 < invalidation 8.36 AND 8.34 ≤ 8.41 (entry - 0.5R)
    const action = decideBarAction({
      currentBar: bar(8.34),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_1_FAILURE_SETUP_INVALIDATION");
    }
  });

  it("EXITS with BAR_1_FAILURE_TRIGGER_REVERSED when trigger reversed (e.g., VWAP reclaim)", () => {
    const action = decideBarAction({
      currentBar: bar(8.50),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: true,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_1_FAILURE_TRIGGER_REVERSED");
    }
  });

  it("Bar 1 boundary: close = invalidation exactly → EXITS (≤ semantics)", () => {
    const action = decideBarAction({
      currentBar: bar(INVALIDATION),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
  });

  it("Bar 1 boundary: close = entry - 0.5R exactly → EXITS (≤ semantics)", () => {
    const action = decideBarAction({
      currentBar: bar(ENTRY_MINUS_HALF_R),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_1_FAILURE_RISK_MULTIPLE");
    }
  });

  it("External protective stop takes precedence over Bar 1 logic", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: { ...emptyExits(), protectiveStopFired: true },
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    }
  });

  it("External target takes precedence over Bar 1 logic", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: { ...emptyExits(), targetReached: true },
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("TARGET_REACHED");
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  §19.2 + §21 Bar 2 logic
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: §19.2 + §21 Bar 2", () => {
  it("HOLDS when bar 2 close is above invalidation AND not no-progress", () => {
    const action = decideBarAction({
      currentBar: bar(8.55), // up 0.08, MFE ~0.67R
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.5 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("HOLD");
  });

  it("EXITS with BAR_2_SETUP_INVALIDATION when close ≤ invalidation", () => {
    const action = decideBarAction({
      currentBar: bar(8.36),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.5 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_2_SETUP_INVALIDATION");
    }
  });

  it("EXITS with BAR_2_NO_PROGRESS when MFE < 0.25R AND close ≤ entry", () => {
    // MFE has been only 0.10R so far, and current close is back to entry
    const action = decideBarAction({
      currentBar: bar(ENTRY), // close = entry
      previousBar: bar(ENTRY + 0.005), // 0.042R above entry
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.10 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_2_NO_PROGRESS");
    }
  });

  it("R-21: Bar 2 NO_PROGRESS boundary: MFE = 0.25R → no exit (strict <)", () => {
    // MFE = 0.25R exactly, close ≤ entry. The rule is `MFE < +0.25R` (strict), so 0.25R passes.
    const action = decideBarAction({
      currentBar: bar(ENTRY),
      previousBar: bar(ENTRY + 0.005),
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.25 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("HOLD");
  });

  it("R-21: Bar 2 NO_PROGRESS does NOT fire when close > entry even with low MFE", () => {
    const action = decideBarAction({
      currentBar: bar(ENTRY + 0.01), // close > entry
      previousBar: bar(ENTRY - 0.005),
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.10 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("HOLD");
  });

  it("Bar 2 setup invalidation takes precedence over no-progress (priority 1)", () => {
    const action = decideBarAction({
      currentBar: bar(8.30), // below invalidation AND below entry
      previousBar: bar(ENTRY + 0.005),
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.10 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_2_SETUP_INVALIDATION");
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Continuation gate (called by Bar 3 and extension logic)
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: continuation gate (§20 + R-07)", () => {
  function gate(close: number, mfeInR: number = 1, vwap: number | null = 8.45, requiresVwap: boolean = false): { passes: boolean; failedClause: string | null } {
    const decision = evaluateContinuationGate({
      tradeState: defaultTradeState({ vwap, setupRequiresVwapSupport: requiresVwap, mfeInR }),
      currentBar: bar(close),
      previousBar: bar(close - 0.05), // prior bar low slightly below current close
    });
    return { passes: decision.passes, failedClause: decision.failedClause };
  }

  it("PASSES when all clauses met (position profitable, above trigger, above VWAP, etc.)", () => {
    // close=8.55 > entry=8.47 (profitable) ✓
    // close=8.55 > trigger=8.40 ✓
    // close=8.55 > vwap=8.45 ✓
    // close=8.55 > prior low=8.50 ✓
    // close=8.55 > invalidation=8.36 ✓
    // remaining target = 8.71 - 8.55 = 0.16 ≥ 0.5 × 0.12 = 0.06 ✓
    const result = gate(8.55, 1.0);
    expect(result.passes).toBe(true);
  });

  it("FAILS on positionProfitable clause when close ≤ entry", () => {
    const result = gate(ENTRY - 0.01);
    expect(result.passes).toBe(false);
    expect(result.failedClause).toBe("positionProfitable");
  });

  it("FAILS on aboveTriggerLevel clause when close ≤ trigger", () => {
    // close=8.39 < trigger=8.40, but profitable
    const result = gate(8.39, 0.5);
    expect(result.passes).toBe(false);
    expect(result.failedClause).toBe("aboveTriggerLevel");
  });

  it("FAILS on aboveVwapIfRequired when VWAP support required and close < VWAP", () => {
    // VWAP Reclaim setup: requires VWAP support
    // close=8.40 < vwap=8.45 → fail
    const result = gate(8.40, 0.5, 8.45, true);
    expect(result.passes).toBe(false);
    expect(result.failedClause).toBe("aboveVwapIfRequired");
  });

  it("FAILS on aboveVwapIfRequired when VWAP support required but vwap is null", () => {
    const result = gate(8.55, 1.0, null, true);
    expect(result.passes).toBe(false);
    expect(result.failedClause).toBe("aboveVwapIfRequired");
  });

  it("FAILS on noLowerLow clause when close < prior bar's low (R-02)", () => {
    // Setup where prior bar low is 8.55, current close is 8.50
    const decision = evaluateContinuationGate({
      tradeState: defaultTradeState(),
      currentBar: bar(8.50),
      previousBar: { ...bar(8.50, 8.55, 8.55, 8.55) }, // prior bar low = 8.55
    });
    expect(decision.passes).toBe(false);
    expect(decision.failedClause).toBe("noLowerLow");
  });

  it("PASSES noLowerLow when previous bar is null (first bar of observation)", () => {
    const decision = evaluateContinuationGate({
      tradeState: defaultTradeState(),
      currentBar: bar(8.55),
      previousBar: null,
    });
    // Other clauses also need to pass
    expect(decision.clauses.find((c) => c.name === "noLowerLow")?.passed).toBe(true);
  });

  it("FAILS on aboveInvalidation when close ≤ invalidation", () => {
    const result = gate(INVALIDATION);
    expect(result.passes).toBe(false);
    expect(result.failedClause).toBe("aboveInvalidation");
  });

  it("R-07: headroom clause FAILS when remaining target < 0.5R AND current R < 1.5R", () => {
    // close=8.50, R=0.12, target=8.71
    // remaining target = 0.21 ≥ 0.06 → PASSES headroom
    // Need a scenario where remaining target < 0.5R AND current R < 1.5R
    // close=8.50 → currentR = (8.50-8.47)/0.12 = 0.25R, remaining = 0.21 ≥ 0.06 → passes
    // Try close = 8.59 → currentR = 1.0R, remaining = 0.12 ≥ 0.06 → passes
    // Try close = 8.64 → currentR = 1.42R, remaining = 0.07 ≥ 0.06 → passes
    // Try close = 8.66 → currentR = 1.58R, remaining = 0.05 < 0.06 → fails 0.5R, but currentR ≥ 1.5R → passes (R-07 alt clause)
    // Need close where currentR < 1.5 AND remaining < 0.06:
    //   currentR = (close - 8.47) / 0.12, remaining = 8.71 - close
    //   (close - 8.47)/0.12 < 1.5 → close < 8.65
    //   8.71 - close < 0.06 → close > 8.65
    //   No overlap! Can't happen.
    // So the headroom clause ALWAYS passes when other conditions are met. This is a v2 design.
    // Test the boundary anyway:
    const decision = evaluateContinuationGate({
      tradeState: defaultTradeState(),
      currentBar: bar(8.65), // currentR = 1.5R exactly, remaining = 0.06 exactly
      previousBar: bar(8.55),
    });
    // currentR = 1.5R, remaining = 0.06 = 0.5R. Either condition satisfied.
    expect(decision.passes).toBe(true);
  });

  it("R-07: headroom clause PASSES via currentR ≥ 1.5R alternative (even with small remaining target)", () => {
    // close = 8.66, currentR = 1.58R, remaining = 0.05 < 0.06
    const decision = evaluateContinuationGate({
      tradeState: defaultTradeState(),
      currentBar: bar(8.66),
      previousBar: bar(8.55),
    });
    expect(decision.passes).toBe(true);
  });

  it("R-07: headroom clause FAILS when remaining target < headroomMinR*R AND current R < headroomMinCurrentR", () => {
    // Per the v2 default config, this case never fires in practice (the gates are designed
    // so that currentR < 1.5 implies remaining > 0.5R for a 2R target). But the rule itself
    // is well-defined. With a tight config, we can construct a failing case.
    const tightConfig: BarStateMachineConfig = {
      ...DEFAULT_BAR_STATE_MACHINE_CONFIG,
      continuationHeadroomMinRMultiple: 1.0,   // require 1.0R remaining
      continuationHeadroomMinCurrentR: 2.0,    // or current R ≥ 2.0
    };
    // close=8.60: currentR = (8.60-8.47)/0.12 = 1.083R, remaining = 8.71-8.60 = 0.11
    //   remaining (0.11) < 1.0 * 0.12 = 0.12 → first condition fails
    //   currentR (1.083) < 2.0 → second condition fails
    // → headroom FAILS
    const decision = evaluateContinuationGate({
      tradeState: defaultTradeState(),
      currentBar: bar(8.60),
      previousBar: bar(8.55),
      config: tightConfig,
    });
    expect(decision.passes).toBe(false);
    expect(decision.failedClause).toBe("headroom");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  §19.3 Bar 3 logic
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: §19.3 Bar 3", () => {
  it("EXTENDS when continuation gate passes and extensions remain", () => {
    const action = decideBarAction({
      currentBar: bar(8.55), // passing scenario
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXTEND");
    if (action.kind === "EXTEND") {
      expect(action.newExtensionsUsed).toBe(1);
      expect(action.barState).toBe("BAR_3");
    }
  });

  it("EXITS with BAR_3_CONTINUATION_FAILED when gate fails", () => {
    // close < entry → positionProfitable clause fails
    const action = decideBarAction({
      currentBar: bar(ENTRY - 0.01),
      previousBar: bar(ENTRY),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 0.5 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_3_CONTINUATION_FAILED");
    }
  });

  it("EXITS with BAR_5_TIME_STOP when gate passes but max extensions already used", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0, extensionsUsed: 2 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_5_TIME_STOP");
    }
  });

  it("EXTENDS twice in sequence (Bar 3 → Bar 4, then Bar 4 → Bar 5)", () => {
    // First evaluation: Bar 3
    const action1 = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0, extensionsUsed: 0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action1.kind).toBe("EXTEND");
    if (action1.kind !== "EXTEND") return;

    // Second evaluation: Bar 4 (currentBarIndex=4, extensionsUsed=1)
    const action2 = decideBarAction({
      currentBar: bar(8.60),
      previousBar: bar(8.55),
      tradeState: defaultTradeState({ currentBarIndex: 4, mfeInR: 1.5, extensionsUsed: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action2.kind).toBe("EXTEND");
    if (action2.kind !== "EXTEND") return;
    expect(action2.newExtensionsUsed).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  §19.4 + §21 Extension bars
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: §19.4 + §21 extension bars", () => {
  it("R-22: Bar 5 always EXITS, even if gate would pass", () => {
    const action = decideBarAction({
      currentBar: bar(8.80), // strongly profitable
      previousBar: bar(8.70),
      tradeState: defaultTradeState({ currentBarIndex: 5, mfeInR: 2.0, extensionsUsed: 2 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_5_TIME_STOP");
    }
  });

  it("R-22: Bar 5 EXITS even when continuation gate would fail — but exit reason is still BAR_5_TIME_STOP", () => {
    // close = entry, gate would fail on positionProfitable
    // But Bar 5 unconditional exit fires FIRST
    const action = decideBarAction({
      currentBar: bar(ENTRY),
      previousBar: bar(ENTRY + 0.01),
      tradeState: defaultTradeState({ currentBarIndex: 5, mfeInR: 0.5, extensionsUsed: 2 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_5_TIME_STOP");
    }
  });

  it("Bar 4 EXITS with BAR_3_CONTINUATION_FAILED when gate fails", () => {
    const action = decideBarAction({
      currentBar: bar(ENTRY - 0.01),
      previousBar: bar(ENTRY),
      tradeState: defaultTradeState({ currentBarIndex: 4, mfeInR: 1.0, extensionsUsed: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_3_CONTINUATION_FAILED");
    }
  });

  it("Bar 4 EXITS with BAR_5_TIME_STOP when gate passes but max extensions used (extensionsUsed=2 already)", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 4, mfeInR: 1.0, extensionsUsed: 2 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_5_TIME_STOP");
    }
  });

  it("Bar 4 EXTENDS when gate passes and extensions remain", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 4, mfeInR: 1.0, extensionsUsed: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXTEND");
    if (action.kind === "EXTEND") {
      expect(action.newExtensionsUsed).toBe(2);
    }
  });

  it("R-24: exactly one bar at a time — extensionsUsed increments by 1, not 2", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0, extensionsUsed: 0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXTEND");
    if (action.kind === "EXTEND") {
      expect(action.newExtensionsUsed).toBe(1);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Priority and external exits
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: priority of exits", () => {
  it("external protective stop takes precedence at any bar", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0 }),
      externalExits: { ...emptyExits(), protectiveStopFired: true },
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    }
  });

  it("external end-of-day takes precedence at any bar", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 1, mfeInR: 0.5 }),
      externalExits: { ...emptyExits(), endOfDayForced: true },
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("END_OF_DAY_FORCED_EXIT");
    }
  });

  it("hard stop beats target when both fire simultaneously", () => {
    // The runner shouldn't pass both true, but if it does, the order in `decideBarAction`
    // is: protectiveStopFired → targetReached. So hard stop wins.
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: { protectiveStopFired: true, targetReached: true, endOfDayForced: false },
      triggerReversed: false,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Configuration flexibility
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: configuration flexibility", () => {
  it("custom bar1FailureRiskMultiple is honored", () => {
    // Default: 0.5R. Custom: 0.3R (tighter)
    const customConfig: BarStateMachineConfig = {
      ...DEFAULT_BAR_STATE_MACHINE_CONFIG,
      bar1FailureRiskMultiple: 0.3,
    };
    // Entry - 0.3R = 8.47 - 0.3*0.12 = 8.434
    // 8.43 ≤ 8.434 → exit
    const action = decideBarAction({
      currentBar: bar(8.43),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
      config: customConfig,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_1_FAILURE_RISK_MULTIPLE");
    }
  });

  it("custom bar2NoProgressMfeRMultiple is honored", () => {
    const customConfig: BarStateMachineConfig = {
      ...DEFAULT_BAR_STATE_MACHINE_CONFIG,
      bar2NoProgressMfeRMultiple: 0.10, // tighter — exit at 0.10R MFE
    };
    const action = decideBarAction({
      currentBar: bar(ENTRY),
      previousBar: bar(ENTRY + 0.005),
      tradeState: defaultTradeState({ currentBarIndex: 2, mfeInR: 0.05 }),
      externalExits: emptyExits(),
      triggerReversed: false,
      config: customConfig,
    });
    expect(action.kind).toBe("EXIT");
    if (action.kind === "EXIT") {
      expect(action.exitReason).toBe("BAR_2_NO_PROGRESS");
    }
  });

  it("custom maxExtensions=1 limits to 1 extension (Bar 3 + 1 bar = Bar 4 total)", () => {
    const customConfig: BarStateMachineConfig = {
      ...DEFAULT_BAR_STATE_MACHINE_CONFIG,
      maxExtensions: 1,
    };
    // Bar 3: gate passes, 0 extensions used → extend to Bar 4 (extensionsUsed=1)
    const action1 = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0, extensionsUsed: 0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
      config: customConfig,
    });
    expect(action1.kind).toBe("EXTEND");
    if (action1.kind !== "EXTEND") return;

    // Bar 4: gate passes, but max extensions (1) already used → exit
    const action2 = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 4, mfeInR: 1.0, extensionsUsed: 1 }),
      externalExits: emptyExits(),
      triggerReversed: false,
      config: customConfig,
    });
    expect(action2.kind).toBe("EXIT");
    if (action2.kind === "EXIT") {
      expect(action2.exitReason).toBe("BAR_5_TIME_STOP");
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Pure / deterministic
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: pure / deterministic", () => {
  it("same input → same output (frozen, no Date.now)", () => {
    const args = {
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    };
    const a = decideBarAction(args);
    const b = decideBarAction(args);
    expect(a).toEqual(b);
  });

  it("actions are frozen", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 3, mfeInR: 1.0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(Object.isFrozen(action)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Edge cases
// ─────────────────────────────────────────────────────────────────────────────

describe("bar-state-machine: edge cases", () => {
  it("Bar 0 returns HOLD (no rule for trigger bar)", () => {
    const action = decideBarAction({
      currentBar: bar(8.40),
      previousBar: null,
      tradeState: defaultTradeState({ currentBarIndex: 0 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("HOLD");
  });

  it("Bar 6 (out of range) returns HOLD (the runner should not call beyond Bar 5)", () => {
    // Per v2 §19.4, the maximum total window is 5 completed post-entry bars.
    // The runner is responsible for not calling beyond Bar 5. If it does, the
    // state machine falls through to the default case and returns HOLD with
    // a diagnostic message.
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({ currentBarIndex: 6, mfeInR: 1.0, extensionsUsed: 2 }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    expect(action.kind).toBe("HOLD");
  });

  it("rPerShare = 0 (entry == stop) does not crash; currentR computed as 0", () => {
    const action = decideBarAction({
      currentBar: bar(8.55),
      previousBar: bar(8.45),
      tradeState: defaultTradeState({
        currentBarIndex: 1,
        entryFillPrice: 8.47,
        stopPrice: 8.47, // same as entry → rPerShare = 0
        invalidationLevel: 8.36,
      }),
      externalExits: emptyExits(),
      triggerReversed: false,
    });
    // 0.5R = 0, so entry - 0.5R = 8.47. close 8.55 > 8.47, so no exit from that rule.
    // The check `close <= state.invalidationLevel` doesn't fire.
    // Result: HOLD.
    expect(action.kind).toBe("HOLD");
  });
});