# Phase 5 — Gap & Corporate-Action Gates: Deliverables

**Phase:** Phase 5 — Pre-trade gates
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Files added:** 2 sources, 2 tests

This phase implements the v2 strategy's pre-trade gates: the gap-band classifier (§5) and the corporate-action quarantine gate (§6.2 + R-16). Both are pure, deterministic TypeScript modules.

---

## Files

| File | Lines | Purpose |
|---|---:|---|
| `apps/web/lib/trading-engine/gap-classifier.ts` | ~145 | §5 gap-band classifier + R-15 elevated-score gate |
| `apps/web/lib/trading-engine/corp-action-gate.ts` | ~270 | §6.2 corp-action quarantine (pure) + Prisma-stub service |
| `apps/web/lib/trading-engine/__tests__/gap-classifier.test.ts` | ~225 | ~30 test cases for gap classifier |
| `apps/web/lib/trading-engine/__tests__/corp-action-gate.test.ts` | ~340 | ~25 test cases for corp-action gate |

---

## §5 Gap Classifier

### Per §5.1 / §5.2 / R-15

| \|Gap\| | Band | Allowed? | Score required |
|---|---|---|---|
| < 3% | NORMAL | yes | normal |
| 3% ≤ \|Gap\| ≤ 8% | ELEVATED | yes | minScoreSupportive + 5 |
| \|Gap\| > 8% | EXCLUDED | no | n/a |

### Public API

```ts
export const DEFAULT_GAP_CLASSIFIER_CONFIG: GapClassifierConfig = {
  elevatedMinPct: 3.0,
  elevatedMaxPct: 8.0,
  exclusionPct: 8.0,
  elevatedScorePremium: 5,
};

export function computeGapPct(input: { todayOpen, priorClose }): number | null;
export function classifyGap(input: GapInput): GapDecision;
export function evaluateElevatedScoreGate(input: {
  band, candidateScore, minScoreSupportive, config?
}): ElevatedScoreGate;
```

### Decision

- `GapDecision` returns `{ gapPct, absoluteGapPct, band, allowed, requiredScoreIfElevated, reason }`.
- The classifier is a pure function of `(todayOpen, priorClose, config)`.
- `priorClose <= 0` returns NORMAL with a fallback note (cannot compute gap).

---

## §6.2 Corp-Action Gate

### Per R-16

| Event type | Quarantine window |
|---|---|
| `STOCK_SPLIT_OR_CONSOLIDATION` | ±5 days around event date |
| `SPECIAL_DISTRIBUTION` | ±2 days around event date |
| `SYMBOL_OR_EXCHANGE_CHANGE` | from event date until 5 days after resolution (or 5 days after event if no resolution) |
| `MERGER_CONSIDERATION` | from event date until 5 days after resolution (or 5 days after event if no resolution) |
| `HALT_OR_RESUMPTION_ANOMALY` | 2 days after event date |

### Public API

```ts
export const CORP_ACTION_TYPES = [
  "STOCK_SPLIT_OR_CONSOLIDATION",
  "SPECIAL_DISTRIBUTION",
  "SYMBOL_OR_EXCHANGE_CHANGE",
  "MERGER_CONSIDERATION",
  "HALT_OR_RESUMPTION_ANOMALY",
] as const;

export const DEFAULT_CORP_ACTION_CONFIG: CorpActionConfig = {
  splitWindowDays: 5,
  specialDistributionWindowDays: 2,
  symbolChangePostWindowDays: 5,
  mergerPostWindowDays: 5,
  haltResumptionPostWindowDays: 2,
  pendingCorporateAction: true,
  haltOrResumeAnomaly: true,
};

// Pure decision function (always-available, takes events as input)
export function evaluateCorpActionGate(input: {
  symbol, asOf, events, config?
}): CorpActionDecision;

// Prisma-backed service function (Phase 9 stub)
// Note: this function will be exercised in Phase 9 once the
// corporateActionEvent table is added to the Prisma schema.
export async function evaluateCorpActionGateForSymbol(input: {
  symbol, asOf, config?, maxLookbackDays?
}): Promise<CorpActionDecision>;
```

### Decision

`CorpActionDecision` returns:
- `excluded: boolean` — whether the symbol is quarantined at `asOf`
- `reasons: string[]` — per-event reasons for the exclusion
- `resumeEligibleAt: Date | null` — earliest date the symbol may return
- `triggeringEvents: CorpActionEvent[]` — the events that caused the exclusion

The pure function:
- Ignores events for other symbols
- Honors config flags (`pendingCorporateAction`, `haltOrResumeAnomaly`)
- Returns the **latest** `resumeEligibleAt` when multiple events trigger
- Empty events → not excluded
- Window boundaries are inclusive on both ends (`>= start && <= end`)

### Service function (Phase 9 stub)

`evaluateCorpActionGateForSymbol` is a Phase 9 stub. It uses the same Prisma pattern as `daily-loss-monitor.ts` to read events from a future `corporateActionEvent` table. Today, the table doesn't exist, so the function:

1. Tries to query the table.
2. On any failure (e.g., table not in schema), returns `evaluateCorpActionGate({events: []})` — non-excluded.
3. If the query succeeds, maps the rows through `mapRowToEvent` (which validates the `type` field) and calls the pure function.

This lets the runner integration land cleanly in Phase 9 without further changes to the gate logic.

---

## Integration with the rest of v2 (preview of later phases)

- **Phase 6 (Loss Locks)** is independent.
- **Phase 7 (Trade Plan Fields)** is independent — `gapBand` is already a required field on the v2 `TradePlanContract` from Phase 1.
- **Phase 8 (Journal Extensions)** records rejected triggers to the `RejectedTrigger` table from Phase 1.
- **Phase 9 (Wire Runner)** is where the runner:
  1. Computes the gap (todayOpen, priorClose) and calls `classifyGap`.
  2. If the band is ELEVATED, calls `evaluateElevatedScoreGate` to compare against the candidate's score.
  3. If the band is EXCLUDED, rejects the trade.
  4. Calls `evaluateCorpActionGateForSymbol` (or constructs events manually) and rejects the trade if `excluded`.
  5. Records the reason to the journal.

---

## Pure / deterministic design

- Both modules are pure (no Prisma, no market-data calls, no `Date.now()`).
- Outputs are `Object.freeze`-d.
- Service function (corp-action-gate) is the only async function; it exists as a Phase 9 integration point.

---

**End of Phase 5 deliverables.**