/**
 * Bar State Machine — pure logic for v2 strategy's in-trade state machine
 * (§19) and time-stop rules (§21).
 *
 * Pure: no Prisma, no market-data calls, no I/O. The caller is responsible
 * for feeding in the current bar's OHLCV plus the running state of the
 * trade (entry fill price, MFE, extensions used, etc.). This keeps the
 * machine testable with synthetic fixtures.
 *
 * Bar numbering (per §19 Definitions):
 *   Bar 0 = trigger bar; entry occurs after Bar 0 closes.
 *   Bar 1 = first completed 5-min candle after entry.
 *   Bar 2 = second completed candle after entry.
 *   Bar 3 = third completed candle after entry (continuation-gate boundary).
 *   Bar 4 = first extension bar (if extended).
 *   Bar 5 = second/final extension bar (always exits).
 *
 * The state machine is called ONCE PER BAR CLOSE with the most recent bar
 * data. It does not keep time on its own; the runner drives the cadence.
 *
 * Continuation gate (§20) is implemented as a separate function so it can
 * be unit-tested independently. The bar state machine calls it at the Bar 3
 * and extension boundaries.
 */
import type { V2MarketRegime } from "./pipeline-contracts";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** The six possible states the runner tracks for each open trade. */
export const BAR_STATES = ["BAR_0", "BAR_1", "BAR_2", "BAR_3", "BAR_4", "BAR_5"] as const;
export type BarState = (typeof BAR_STATES)[number];

/** A single 5-minute bar. */
export interface StateMachineBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Configuration snapshot frozen into the trade plan (v2 §17 + R-24). */
export type BarStateMachineConfig = Readonly<{
  /** Number of completed post-entry bars in the base window (default 3). */
  baseWindowBars: number;
  /** Number of additional single-bar extensions permitted (default 2). */
  maxExtensions: number;
  /** Bar 1 failure threshold: close ≤ entry - (this × R) ⇒ Bar 1 failure exit. */
  bar1FailureRiskMultiple: number;
  /** Bar 2 no-progress: MFE < (this × R) AND close ≤ entry ⇒ exit. */
  bar2NoProgressMfeRMultiple: number;
  /**
   * Continuation-gate headroom premium (R-07): remaining target must be at
   * least (this × R) OR current R ≥ 1.5R for the headroom clause to pass.
   * Default 0.5.
   */
  continuationHeadroomMinRMultiple?: number;
  /**
   * Continuation-gate headroom alternative: if current R ≥ this, the
   * headroom clause passes regardless of remaining target.
   * Default 1.5.
   */
  continuationHeadroomMinCurrentR?: number;
}>;

/** Default config matching v2 strategy doc §28 + Phase 0 resolution R-24. */
export const DEFAULT_BAR_STATE_MACHINE_CONFIG: BarStateMachineConfig = Object.freeze({
  baseWindowBars: 3,
  maxExtensions: 2,
  bar1FailureRiskMultiple: 0.5,
  bar2NoProgressMfeRMultiple: 0.25,
  continuationHeadroomMinRMultiple: 0.5,
  continuationHeadroomMinCurrentR: 1.5,
});

/** Snapshot of the running trade's state, passed in on every bar evaluation. */
export type TradeStateSnapshot = Readonly<{
  /** Fill price of the entry order. Used for all R-multiples. */
  entryFillPrice: number;
  /** Hard stop price (structural). */
  stopPrice: number;
  /** Target price (for fixed-target models; null for partial-runner). */
  targetPrice: number;
  /** Setup-specific structural invalidation level. */
  invalidationLevel: number;
  /** Trigger/reference level (e.g., breakout level, reclaim level). */
  triggerLevel: number;
  /** Maximum favorable excursion in R-multiples since entry. */
  mfeInR: number;
  /** Maximum adverse excursion in R-multiples since entry. */
  maeInR: number;
  /** Number of extensions already used (0 initially). */
  extensionsUsed: number;
  /** Bar index 1..5 currently being evaluated. */
  currentBarIndex: number;
  /** VWAP of the symbol (used by §20 continuation gate). null if not available. */
  vwap: number | null;
  /** Whether the current setup requires VWAP support (e.g., VWAP Reclaim). */
  setupRequiresVwapSupport: boolean;
}>;

/** Possible actions returned by the state machine. */
export type BarStateMachineAction =
  | { kind: "HOLD"; barState: BarState; reasons: ReadonlyArray<string> }
  | { kind: "EXTEND"; barState: BarState; newExtensionsUsed: number; reasons: ReadonlyArray<string> }
  | { kind: "EXIT"; barState: BarState; exitReason: BarExitReason; reasons: ReadonlyArray<string> };

/** All exit reasons emitted by the state machine. Stable string codes. */
export type BarExitReason =
  | "BAR_1_FAILURE_SETUP_INVALIDATION"
  | "BAR_1_FAILURE_RISK_MULTIPLE"
  | "BAR_1_FAILURE_TRIGGER_REVERSED"
  | "BAR_2_NO_PROGRESS"
  | "BAR_2_SETUP_INVALIDATION"
  | "BAR_3_CONTINUATION_FAILED"
  | "BAR_5_TIME_STOP"
  | "PROTECTIVE_STOP_EXECUTED"     // passed in by the caller
  | "TARGET_REACHED"               // passed in by the caller
  | "END_OF_DAY_FORCED_EXIT";      // passed in by the caller

/** External exit signals (hard stop, target, end-of-day). */
export type ExternalExits = Readonly<{
  protectiveStopFired: boolean;
  targetReached: boolean;
  endOfDayForced: boolean;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Continuation gate (§20 + R-07)
// ─────────────────────────────────────────────────────────────────────────────

/** Inputs to the continuation gate. */
export type ContinuationGateInput = Readonly<{
  tradeState: TradeStateSnapshot;
  /** The current bar that just closed. */
  currentBar: StateMachineBar;
  /** The previous completed bar (used for the structural-low clause). */
  previousBar: StateMachineBar | null;
  /** Optional headroom config (defaults from BarStateMachineConfig). */
  config?: BarStateMachineConfig;
}>;

/** Single clause evaluation result for diagnostic logging. */
export type ContinuationClauseEvaluation = Readonly<{
  name: string;
  passed: boolean;
  message: string;
}>;

/** Continuation gate decision. */
export type ContinuationGateDecision = Readonly<{
  passes: boolean;
  clauses: ReadonlyArray<ContinuationClauseEvaluation>;
  /** First failing clause (for diagnostic). */
  failedClause: string | null;
}>;

/**
 * Evaluate the v2 §20 continuation gate. All clauses must pass; any failure
 * makes the gate fail. The gate is binary: HOLD/EXTEND vs CLOSE.
 */
export function evaluateContinuationGate(input: ContinuationGateInput): ContinuationGateDecision {
  const config = input.config ?? DEFAULT_BAR_STATE_MACHINE_CONFIG;
  const state = input.tradeState;
  const current = input.currentBar;
  const previous = input.previousBar;
  const headroomMinR = config.continuationHeadroomMinRMultiple ?? 0.5;
  const headroomMinCurrentR = config.continuationHeadroomMinCurrentR ?? 1.5;

  const rPerShare = state.entryFillPrice - state.stopPrice;
  const currentR = rPerShare > 0 ? (current.close - state.entryFillPrice) / rPerShare : 0;
  const remainingTarget = state.targetPrice - current.close;

  const clauses: ContinuationClauseEvaluation[] = [
    {
      name: "positionProfitable",
      passed: current.close > state.entryFillPrice,
      message: `Close ${current.close.toFixed(2)} > entry ${state.entryFillPrice.toFixed(2)}`,
    },
    {
      name: "aboveTriggerLevel",
      passed: current.close > state.triggerLevel,
      message: `Close ${current.close.toFixed(2)} > trigger ${state.triggerLevel.toFixed(2)}`,
    },
    {
      name: "aboveVwapIfRequired",
      passed: !state.setupRequiresVwapSupport || (state.vwap !== null && current.close > state.vwap),
      message: state.setupRequiresVwapSupport
        ? (state.vwap === null
            ? "VWAP support required but unavailable — clause fails"
            : `Close ${current.close.toFixed(2)} > VWAP ${state.vwap.toFixed(2)}`)
        : "VWAP support not required — clause passes",
    },
    {
      name: "noLowerLow",
      passed: previous === null
        ? true   // First bar of the observation window — no prior reference
        : current.close > previous.low,
      message: previous === null
        ? "No prior bar — clause trivially passes"
        : `Close ${current.close.toFixed(2)} > prior low ${previous.low.toFixed(2)}`,
    },
    {
      name: "aboveInvalidation",
      passed: current.close > state.invalidationLevel,
      message: `Close ${current.close.toFixed(2)} > invalidation ${state.invalidationLevel.toFixed(2)}`,
    },
    {
      // R-07: headroom clause replaced with numeric rule.
      // Pass when remaining target ≥ (headroomMinR × R) OR current R ≥ headroomMinCurrentR.
      name: "headroom",
      passed: remainingTarget >= headroomMinR * rPerShare || currentR >= headroomMinCurrentR,
      message: `Remaining target ${remainingTarget.toFixed(2)} ≥ ${(headroomMinR * rPerShare).toFixed(2)} ` +
        `OR current R ${currentR.toFixed(2)} ≥ ${headroomMinCurrentR.toFixed(2)}`,
    },
  ];

  const failed = clauses.find((c) => !c.passed);
  return Object.freeze({
    passes: !failed,
    clauses: Object.freeze([...clauses]),
    failedClause: failed?.name ?? null,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Main state machine
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Decide the bar action for the most recently completed bar.
 *
 * The caller supplies:
 *   - `currentBar` — the bar that just closed
 *   - `tradeState` — running state of the trade (entry, MFE, etc.)
 *   - `externalExits` — whether hard stop / target / end-of-day has fired
 *   - `triggerReversed` — setup-specific signal (e.g., VWAP reclaim invalidation)
 *
 * Returns a `BarStateMachineAction` (HOLD / EXTEND / EXIT) with diagnostic
 * reasons. The caller is responsible for executing the action (placing
 * an exit order, extending the observation window, etc.).
 */
export function decideBarAction(input: {
  currentBar: StateMachineBar;
  /** The bar before currentBar. null when evaluating Bar 1 (use Bar 0 = trigger bar). */
  previousBar: StateMachineBar | null;
  tradeState: TradeStateSnapshot;
  externalExits: ExternalExits;
  /** Setup-specific signal: e.g., VWAP reclaim closing back below its stored invalidation. */
  triggerReversed: boolean;
  config?: BarStateMachineConfig;
}): BarStateMachineAction {
  const config = input.config ?? DEFAULT_BAR_STATE_MACHINE_CONFIG;
  const state = input.tradeState;
  const current = input.currentBar;
  const rPerShare = state.entryFillPrice - state.stopPrice;
  const currentR = rPerShare > 0 ? (current.close - state.entryFillPrice) / rPerShare : 0;
  const currentState = barIndexToState(state.currentBarIndex);

  // Priority 1: External exits (hard stop, target, end-of-day) take precedence.
  if (input.externalExits.protectiveStopFired) {
    return { kind: "EXIT", barState: currentState, exitReason: "PROTECTIVE_STOP_EXECUTED", reasons: ["Protective stop fired before bar evaluation"] };
  }
  if (input.externalExits.targetReached) {
    return { kind: "EXIT", barState: currentState, exitReason: "TARGET_REACHED", reasons: ["Target reached before bar evaluation"] };
  }
  if (input.externalExits.endOfDayForced) {
    return { kind: "EXIT", barState: currentState, exitReason: "END_OF_DAY_FORCED_EXIT", reasons: ["End-of-day forced exit before bar evaluation"] };
  }

  // Priority 2: Bar-specific rules per §19 + R-14.
  switch (state.currentBarIndex) {
    case 1:
      return decideBar1Action({ current, state, rPerShare, triggerReversed: input.triggerReversed, currentState, config });
    case 2:
      return decideBar2Action({ current, state, rPerShare, currentState, config });
    case 3:
      return decideBar3Action({ current, previousBar: input.previousBar, state, rPerShare, currentState, config });
    case 4:
    case 5:
      return decideExtensionBarAction({ current, previousBar: input.previousBar, state, rPerShare, currentState, config });
    default:
      // Bar 0 is the trigger bar — this function should not be called for it.
      return { kind: "HOLD", barState: currentState, reasons: [`No state-machine rule for bar index ${state.currentBarIndex}`] };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Per-bar decision helpers
// ─────────────────────────────────────────────────────────────────────────────

function decideBar1Action(input: {
  current: StateMachineBar;
  state: TradeStateSnapshot;
  rPerShare: number;
  triggerReversed: boolean;
  currentState: BarState;
  config: BarStateMachineConfig;
}): BarStateMachineAction {
  const { current, state, rPerShare, triggerReversed, currentState, config } = input;
  const entryMinusHalfR = state.entryFillPrice - config.bar1FailureRiskMultiple * rPerShare;
  const reasons: string[] = [];

  // R-14 priority: setup invalidation first, then risk-multiple, then trigger reversed.
  if (current.close <= state.invalidationLevel) {
    reasons.push(`Bar 1 close ${current.close.toFixed(2)} ≤ invalidation ${state.invalidationLevel.toFixed(2)}`);
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_1_FAILURE_SETUP_INVALIDATION", reasons: Object.freeze([...reasons]) };
  }
  if (current.close <= entryMinusHalfR) {
    reasons.push(
      `Bar 1 close ${current.close.toFixed(2)} ≤ entry - ${config.bar1FailureRiskMultiple}R = ${entryMinusHalfR.toFixed(2)}`
    );
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_1_FAILURE_RISK_MULTIPLE", reasons: Object.freeze([...reasons]) };
  }
  if (triggerReversed) {
    reasons.push("Bar 1: setup-specific trigger condition has fully reversed");
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_1_FAILURE_TRIGGER_REVERSED", reasons: Object.freeze([...reasons]) };
  }

  reasons.push(`Bar 1 close ${current.close.toFixed(2)} above all failure thresholds`);
  return { kind: "HOLD", barState: currentState, reasons: Object.freeze([...reasons]) };
}

function decideBar2Action(input: {
  current: StateMachineBar;
  state: TradeStateSnapshot;
  rPerShare: number;
  currentState: BarState;
  config: BarStateMachineConfig;
}): BarStateMachineAction {
  const { current, state, rPerShare, currentState, config } = input;
  const reasons: string[] = [];

  // §19.2: setup invalidation always fires (priority).
  if (current.close <= state.invalidationLevel) {
    reasons.push(`Bar 2 close ${current.close.toFixed(2)} ≤ invalidation ${state.invalidationLevel.toFixed(2)}`);
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_2_SETUP_INVALIDATION", reasons: Object.freeze([...reasons]) };
  }

  // §21 early no-progress time stop: MFE < +0.25R AND close ≤ entry.
  const mfeThreshold = config.bar2NoProgressMfeRMultiple * rPerShare;
  const currentR = rPerShare > 0 ? (current.close - state.entryFillPrice) / rPerShare : 0;
  const noProgress = state.mfeInR < config.bar2NoProgressMfeRMultiple && current.close <= state.entryFillPrice;
  if (noProgress) {
    reasons.push(
      `Bar 2: MFE ${state.mfeInR.toFixed(2)}R < ${config.bar2NoProgressMfeRMultiple}R ` +
      `AND close ${current.close.toFixed(2)} ≤ entry ${state.entryFillPrice.toFixed(2)}`
    );
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_2_NO_PROGRESS", reasons: Object.freeze([...reasons]) };
  }

  reasons.push(`Bar 2: invalidation held; currentR = ${currentR.toFixed(2)}R (not no-progress)`);
  return { kind: "HOLD", barState: currentState, reasons: Object.freeze([...reasons]) };
}

function decideBar3Action(input: {
  current: StateMachineBar;
  previousBar: StateMachineBar | null;
  state: TradeStateSnapshot;
  rPerShare: number;
  currentState: BarState;
  config: BarStateMachineConfig;
}): BarStateMachineAction {
  const { current, previousBar, state, currentState, config } = input;
  const reasons: string[] = [];

  const gate = evaluateContinuationGate({ tradeState: state, currentBar: current, previousBar, config });
  if (!gate.passes) {
    reasons.push(`Bar 3 continuation gate failed on clause: ${gate.failedClause}`);
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_3_CONTINUATION_FAILED", reasons: Object.freeze([...reasons]) };
  }

  if (state.extensionsUsed >= config.maxExtensions) {
    reasons.push(`Bar 3: continuation gate passed but max extensions ${config.maxExtensions} already used`);
    return { kind: "EXIT", barState: currentState, exitReason: "BAR_5_TIME_STOP", reasons: Object.freeze([...reasons]) };
  }

  reasons.push(`Bar 3: continuation gate passed; extending by 1 bar (extension ${state.extensionsUsed + 1}/${config.maxExtensions})`);
  return {
    kind: "EXTEND",
    barState: currentState,
    newExtensionsUsed: state.extensionsUsed + 1,
    reasons: Object.freeze([...reasons]),
  };
}

function decideExtensionBarAction(input: {
  current: StateMachineBar;
  previousBar: StateMachineBar | null;
  state: TradeStateSnapshot;
  rPerShare: number;
  currentState: BarState;
  config: BarStateMachineConfig;
}): BarStateMachineAction {
  const { current, previousBar, state, currentState, config } = input;

  // Bar 5 is the unconditional exit (R-22): exit regardless of gate.
  if (state.currentBarIndex === 5) {
    return {
      kind: "EXIT",
      barState: currentState,
      exitReason: "BAR_5_TIME_STOP",
      reasons: Object.freeze(["Bar 5: maximum time stop, unconditional exit (R-22)"]),
    };
  }

  // Bar 4 (and any further extension): re-evaluate the gate.
  const gate = evaluateContinuationGate({ tradeState: state, currentBar: current, previousBar, config });
  if (!gate.passes) {
    return {
      kind: "EXIT",
      barState: currentState,
      exitReason: "BAR_3_CONTINUATION_FAILED",
      reasons: Object.freeze([`Bar ${state.currentBarIndex} continuation gate failed on clause: ${gate.failedClause}`]),
    };
  }

  if (state.extensionsUsed >= config.maxExtensions) {
    return {
      kind: "EXIT",
      barState: currentState,
      exitReason: "BAR_5_TIME_STOP",
      reasons: Object.freeze([`Bar ${state.currentBarIndex}: continuation gate passed but max extensions ${config.maxExtensions} used`]),
    };
  }

  return {
    kind: "EXTEND",
    barState: currentState,
    newExtensionsUsed: state.extensionsUsed + 1,
    reasons: Object.freeze([`Bar ${state.currentBarIndex}: continuation gate passed; extending by 1 bar`]),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

function barIndexToState(index: number): BarState {
  switch (index) {
    case 0: return "BAR_0";
    case 1: return "BAR_1";
    case 2: return "BAR_2";
    case 3: return "BAR_3";
    case 4: return "BAR_4";
    case 5: return "BAR_5";
    default: return "BAR_5"; // beyond the window — treat as bar 5
  }
}