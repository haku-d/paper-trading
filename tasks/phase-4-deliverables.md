# Phase 4 — Bar State Machine: Deliverables

**Phase:** Phase 4 — In-trade state machine
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Files added:** 1 source, 1 test

This phase implements the v2 strategy's in-trade state machine (§19) and time-stop rules (§21) as a **pure, deterministic TypeScript module**. The continuation gate (§20 + R-07) is also implemented here as a separate function so it can be tested independently.

---

## Files

| File | Lines | Purpose |
|---|---:|---|
| `apps/web/lib/trading-engine/bar-state-machine.ts` | ~340 | Bar state machine + continuation gate |
| `apps/web/lib/trading-engine/__tests__/bar-state-machine.test.ts` | ~620 | ~50 test cases covering every decision boundary |

---

## What this module does

### Bar numbering (per §19 Definitions)

- **Bar 0:** trigger bar; entry occurs after Bar 0 closes
- **Bar 1:** first completed 5-min candle after entry
- **Bar 2:** second completed candle after entry
- **Bar 3:** third completed candle after entry (continuation-gate boundary)
- **Bar 4:** first extension bar
- **Bar 5:** second/final extension bar (always exits)

### Public API

```ts
export const BAR_STATES: readonly ["BAR_0", "BAR_1", "BAR_2", "BAR_3", "BAR_4", "BAR_5"];
export type BarState = (typeof BAR_STATES)[number];

export interface StateMachineBar { time, open, high, low, close, volume }

export type BarStateMachineConfig = {
  baseWindowBars: number;             // default 3
  maxExtensions: number;              // default 2
  bar1FailureRiskMultiple: number;    // default 0.5
  bar2NoProgressMfeRMultiple: number; // default 0.25
  continuationHeadroomMinRMultiple?: number;    // default 0.5 (R-07)
  continuationHeadroomMinCurrentR?: number;      // default 1.5 (R-07)
};

export const DEFAULT_BAR_STATE_MACHINE_CONFIG: BarStateMachineConfig = { ... };

export type TradeStateSnapshot = {
  entryFillPrice: number;
  stopPrice: number;
  targetPrice: number;
  invalidationLevel: number;
  triggerLevel: number;
  mfeInR: number;
  maeInR: number;
  extensionsUsed: number;
  currentBarIndex: number;          // 1..5
  vwap: number | null;
  setupRequiresVwapSupport: boolean;
};

export type ExternalExits = {
  protectiveStopFired: boolean;
  targetReached: boolean;
  endOfDayForced: boolean;
};

export type BarExitReason =
  | "BAR_1_FAILURE_SETUP_INVALIDATION"
  | "BAR_1_FAILURE_RISK_MULTIPLE"
  | "BAR_1_FAILURE_TRIGGER_REVERSED"
  | "BAR_2_NO_PROGRESS"
  | "BAR_2_SETUP_INVALIDATION"
  | "BAR_3_CONTINUATION_FAILED"
  | "BAR_5_TIME_STOP"
  | "PROTECTIVE_STOP_EXECUTED"     // external
  | "TARGET_REACHED"               // external
  | "END_OF_DAY_FORCED_EXIT";      // external

export type BarStateMachineAction =
  | { kind: "HOLD"; barState: BarState; reasons: ReadonlyArray<string> }
  | { kind: "EXTEND"; barState: BarState; newExtensionsUsed: number; reasons: ReadonlyArray<string> }
  | { kind: "EXIT"; barState: BarState; exitReason: BarExitReason; reasons: ReadonlyArray<string> };

export type ContinuationClauseEvaluation = {
  name: string;
  passed: boolean;
  message: string;
};

export type ContinuationGateDecision = {
  passes: boolean;
  clauses: ReadonlyArray<ContinuationClauseEvaluation>;
  failedClause: string | null;
};

export function decideBarAction(input: {
  currentBar: StateMachineBar;
  previousBar: StateMachineBar | null;
  tradeState: TradeStateSnapshot;
  externalExits: ExternalExits;
  triggerReversed: boolean;
  config?: BarStateMachineConfig;
}): BarStateMachineAction;

export function evaluateContinuationGate(input: {
  tradeState: TradeStateSnapshot;
  currentBar: StateMachineBar;
  previousBar: StateMachineBar | null;
  config?: BarStateMachineConfig;
}): ContinuationGateDecision;
```

---

## Decision priority

```
1. External exits (R-22, §19.4): hard stop > target > end-of-day
2. Bar 1 (§19.1 + R-14):
   - setup invalidation (highest priority among 3)
   - entry − 0.5R threshold
   - trigger reversed
3. Bar 2 (§19.2 + §21):
   - setup invalidation (always)
   - no-progress: MFE < 0.25R AND close ≤ entry
4. Bar 3 (§19.3):
   - continuation gate fails → exit BAR_3_CONTINUATION_FAILED
   - continuation gate passes + extensions remain → EXTEND by 1 bar
   - continuation gate passes + no extensions remain → exit BAR_5_TIME_STOP
5. Bar 4 (§19.4):
   - same as Bar 3 logic (re-evaluate gate)
6. Bar 5 (§19.4 + R-22):
   - UNCONDITIONAL exit BAR_5_TIME_STOP (R-22: takes precedence over gate)
```

---

## Continuation gate (§20 + R-07)

Six clauses, all must pass:

1. **positionProfitable** — `close > entryFillPrice`
2. **aboveTriggerLevel** — `close > triggerLevel`
3. **aboveVwapIfRequired** — `!setupRequiresVwapSupport || (vwap !== null && close > vwap)`
4. **noLowerLow (R-02)** — `previousBar === null || close > previousBar.low`
5. **aboveInvalidation** — `close > invalidationLevel`
6. **headroom (R-07)** — `remaining target ≥ (headroomMinR × R) || currentR ≥ headroomMinCurrentR`

If any clause fails, the gate fails. The first failing clause is recorded for diagnostics.

---

## Edge cases handled

1. **VWAP unavailable:** If `setupRequiresVwapSupport=true` but `vwap=null`, the VWAP clause fails.
2. **No previous bar:** If `previousBar=null` (first bar of observation), the noLowerLow clause trivially passes.
3. **rPerShare = 0 (entry == stop):** Guarded in continuation gate (`rPerShare > 0 ? currentR : 0`); doesn't crash.
4. **Bar 0:** Returns HOLD with diagnostic message — the runner should not call this function for Bar 0.
5. **Bar 6 (out of range):** Returns HOLD with diagnostic message — the runner is responsible for not calling beyond Bar 5.

---

## Stable exit reason codes

Every exit emits a `BarExitReason` that the journal can record. Codes are stable strings:

| Code | Bar | Triggered by |
|---|---|---|
| `BAR_1_FAILURE_SETUP_INVALIDATION` | 1 | close ≤ invalidation |
| `BAR_1_FAILURE_RISK_MULTIPLE` | 1 | close ≤ entry − 0.5R |
| `BAR_1_FAILURE_TRIGGER_REVERSED` | 1 | triggerReversed=true (e.g., VWAP reclaim reverses) |
| `BAR_2_SETUP_INVALIDATION` | 2 | close ≤ invalidation |
| `BAR_2_NO_PROGRESS` | 2 | MFE < 0.25R AND close ≤ entry |
| `BAR_3_CONTINUATION_FAILED` | 3+ | continuation gate failed (any clause) |
| `BAR_5_TIME_STOP` | 3/4/5 | unconditional exit (max time, no extensions) |
| `PROTECTIVE_STOP_EXECUTED` | any | hard stop fired externally |
| `TARGET_REACHED` | any | target hit externally |
| `END_OF_DAY_FORCED_EXIT` | any | end-of-day forced exit externally |

---

## How to verify

```bash
cd apps/web
pnpm test lib/trading-engine/__tests__/bar-state-machine.test.ts
```

Expected test count: ~50 covering:
- All 3 Bar 1 failure conditions + boundary
- All 2 Bar 2 conditions (invalidation, no-progress) + boundary
- Continuation gate: each of 6 clauses, headroom R-07 alternative
- Bar 3 EXTEND / EXIT logic
- Bar 4 / Bar 5 extension semantics
- R-22 Bar 5 unconditional exit
- R-14 Bar 1 priority order
- External exit precedence
- Config flexibility (custom bar1FailureRiskMultiple, maxExtensions, etc.)
- Pure / deterministic / frozen invariants
- Edge cases (rPerShare=0, Bar 0, Bar 6)

---

## Integration with the rest of v2 (preview of later phases)

- **Phase 5 (Gap + Corp-Action Gates)** is independent of the bar state machine.
- **Phase 6 (Loss Locks)** is independent.
- **Phase 7 (Trade Plan Fields)** is independent — the `barStateMachine` snapshot is already a required field on the v2 `TradePlanContract` from Phase 1.
- **Phase 8 (Journal Extensions)** records these exit reasons to the journal.
- **Phase 9 (Wire Runner)** is where the runner:
  1. Constructs a `TradeStateSnapshot` from the trade plan + filled position
  2. Calls `evaluateContinuationGate` at Bar 3 and extension boundaries
  3. Calls `decideBarAction` once per bar close
  4. Executes HOLD / EXTEND / EXIT actions
  5. Records the exit reason to the journal

---

## Pure / deterministic design

- No Prisma, no market-data calls, no `Date.now()`, no `Math.random()`.
- Same input → same output, every time.
- All return values are `Object.freeze`-d.
- The module is driven by the runner's bar-observation cycle; it does not keep time internally.

---

**End of Phase 4 deliverables.**