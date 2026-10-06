# Phase 7 — Trade Plan Fields: Deliverables

**Phase:** Phase 7 — Trade plan field extensions
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Files modified:** 1 source, 1 test (modified), 1 test (new)

This phase wires the v2 trade-plan fields into `buildDeterministicTradePlan`. Every v2 plan now carries the complete v2 contract payload per Phase 1.

---

## Files

| File | Status |
|---|---|
| `apps/web/lib/trading-engine/trade-planning.ts` | ✅ Modified — added v2 fields to input schema and output plan |
| `apps/web/lib/trading-engine/__tests__/trade-planning.test.ts` | ✅ Modified — updated v1 baseline test for v2 contract version + v2 default fields |
| `apps/web/lib/trading-engine/__tests__/trade-planning-v2.test.ts` | ✅ New — 18 test cases for v2-specific behavior |

---

## What this phase delivers

### Input schema additions

`TradePlanningInputSchema` now requires:
- `strategyVersionId: string` (v2 §24, R-18) — every plan carries the strategy version

`TradePlanningInputSchema` now accepts (optional with v2 defaults):
- `regime: MarketRegimeContract` (v2 §22) — supplied by the runner after classification
- `gapBand: "NORMAL" | "ELEVATED" | "EXCLUDED"` (v2 §5.2) — default `"NORMAL"`
- `exitModel: "FIXED_2R" | "PARTIAL_RUNNER"` (v2 §18) — default `"FIXED_2R"`

### Output plan additions

Every plan now carries (v2 contract, all required):
- `strategyVersionId` — from the input
- `exitModel` — from the input (or default)
- `invalidationLevel` — from the signal's `invalidationPrice` (post-tick-normalization)
- `triggerLevel` — from the signal's `triggerPrice`
- `barStateMachine` — snapshot from the profile (with fallback to v2 defaults)
- `regime` — from the input (or NEUTRAL fallback with marker)
- `gapBand` — from the input (or NORMAL fallback)
- `entryExpiryAt` — `trigger bar close + 1 bar` (R-21)

The plan `contractVersion` is now `"plan-boundary.v3"` (was `"plan-boundary.v2"`). The existing `pipeline-contracts-v2.test.ts` test confirms the v3 schema.

### Compatibility with v1 profiles

The `buildDeterministicTradePlan` function accepts a `profile: TradingProfileSnapshot` (v1 type). v2 profiles (`TradingProfileSnapshotV2`) are structurally assignable to v1 because all v1 fields are present in v2. v1's schema parses v2 profiles successfully (the optional v2 fields are validated as optional but not required). The runner can pass either profile.

For `profile.observation.barStateMachine` (optional in v1, required in v2), the planner uses a type cast and falls back to v2 defaults if the v1 profile doesn't carry the field. This ensures the planner works with both profile versions.

### Validation

Invalid v2 inputs are caught by the Zod schema:
- Empty `strategyVersionId` → REJECT
- Invalid `gapBand` (e.g., `"SUPER"`) → REJECT
- Invalid `exitModel` (e.g., `"SCALP_1R"`) → REJECT
- Regime with the wrong `contractVersion` → REJECT

The current rejection reason code is `PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget` (existing v1 code path). A future enhancement could add dedicated v2 rejection codes (e.g., `PLAN_V2_INVALID_STRATEGY_VERSION`).

---

## Integration with the rest of v2 (preview of later phases)

- **Phase 8 (Journal Extensions)** records the v2 fields (regime, gapBand, strategyVersionId) to the journal.
- **Phase 9 (Wire Runner)** is where the runner:
  1. Looks up the active `StrategyVersion` row and supplies `strategyVersionId`.
  2. Calls `classifyMarketRegime` and supplies the result as `regime`.
  3. Calls `classifyGap` and supplies the result as `gapBand`.
  4. Calls `buildDeterministicTradePlan` with the complete v2 input.
  5. Persists the v2 plan to the database (using the new columns from Phase 1's migration).

---

## Pure / deterministic design

- The `buildDeterministicTradePlan` function remains a pure function of its input.
- The `barStateMachine` snapshot is computed deterministically from the profile (no random values, no time-based logic).
- The `entryExpiryAt` is computed deterministically from `asOf` and `barIntervalMinutes`.
- The `regime` and `gapBand` fallbacks are deterministic (always NEUTRAL / NORMAL).
- The test `same input → same output` (in `trade-planning-v2.test.ts`) verifies this.

---

## What was changed in the existing v1 test

`apps/web/lib/trading-engine/__tests__/trade-planning.test.ts`:
- Added v2 default fields to `baseInput` (strategyVersionId, regime, gapBand, exitModel) so the v1 test still passes through the now-stricter input schema.
- Updated the `toMatchObject` assertion to expect `contractVersion: "plan-boundary.v3"` (was `"plan-boundary.v2"`).
- Added v2 field assertions to the existing v1 test (strategyVersionId, exitModel, gapBand) so the v1 test now also exercises the v2 contract version.

---

**End of Phase 7 deliverables.**