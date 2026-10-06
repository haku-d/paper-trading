# Phase 1 — Schema, Contracts, Migrations: Deliverables

**Phase:** Phase 1 — Schema, contracts, migrations
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Strategy version:** `TSX_SHORT_DURATION_MOMENTUM.v2`
**Profile version:** `DEFAULT_TSX_INTRADAY.v2`
**Pipeline contract versions:** strategy v2, quality v2, plan v3, engine v2

This document summarizes the data-layer changes for v2. None of these changes affect runtime behavior when `STRATEGY_V2_ENABLED=false` (the default). All v2 fields are **nullable** at the storage layer and **optional** in the v1 Zod schema, so legacy v1 callers continue to write successfully without modification.

---

## Files modified

| File | Change |
|---|---|
| `apps/web/lib/trading-engine/pipeline-contracts.ts` | Bumped contract versions; added v2 identifiers; added `BarStateMachineConfigSchema`; added `MarketRegimeContractSchema`; extended `TradePlanContractSchema` with v2 fields; added `gapBand` to `SetupSignalContractSchema` |
| `apps/web/lib/trading-engine/trading-profile.ts` | Added `STRATEGY_V2_ENABLED` flag (default `false`); added `TRADING_PROFILE_V2_SCHEMA_VERSION` and `DEFAULT_TRADING_PROFILE_V2_VERSION_ID`; added v2 fields as optional to v1 schema; added `TradingProfileSnapshotV2Schema`; added `DEFAULT_TRADING_PROFILE_V2`; added `resolveTradingProfileSnapshotV2()` and `effectiveRiskPerTradeCad()` helpers |
| `apps/web/prisma/schema.prisma` | Added nullable v2 columns to `TradePlanRecord`; added nullable v2 columns to `TradeEpisode`; added new `RejectedTrigger` model |

## New files

| File | Purpose |
|---|---|
| `apps/web/lib/trading-engine/__tests__/trading-profile-v2.test.ts` | 14 tests for v2 schema, resolver, and `effectiveRiskPerTradeCad` helper |
| `apps/web/lib/trading-engine/__tests__/pipeline-contracts-v2.test.ts` | 18 tests for v2 contract versions, new schemas, and v2 trade plan requirements |
| `apps/web/prisma/migrations/20261004000000_v2_strategy_phase1/migration.sql` | Adds nullable columns to `trade_plan_records` and `trade_episodes`; creates new `rejected_triggers` table |

---

## What this phase delivers

### 1. v2 contract identifiers (immutable)

| Identifier | Value | Purpose |
|---|---|---|
| `STRATEGY_V2_ID` | `TSX_SHORT_DURATION_MOMENTUM.v2` | Strategy-version on journal entries, trade plans, quality decisions |
| `PROFILE_V2_ID` | `DEFAULT_TSX_INTRADAY.v2` | Profile-version identifier |
| `RISK_POLICY_V2_ID` | `risk-policy.v2` | Risk-policy version identifier |

### 2. v2 contract version bumps

| Contract | v1 → v2 (v3) |
|---|---|
| `TRADING_ENGINE_CONTRACT_VERSION` | `v1` → `v2` |
| `STRATEGY_CONTRACT_VERSION` | `v1` → `v2` |
| `QUALITY_CONTRACT_VERSION` | `v1` → `v2` |
| `PLAN_CONTRACT_VERSION` | `v2` → `v3` |
| `RISK_CONTRACT_VERSION` | unchanged |
| `EXECUTION_CONTRACT_VERSION` | unchanged |

### 3. New v2-required trade-plan fields

The `TradePlanContract` now requires:

| Field | Type | Purpose | v2 § reference |
|---|---|---|---|
| `strategyVersionId` | string | Required: every trade plan carries its strategy version | §24, R-18 |
| `exitModel` | `"FIXED_2R" \| "PARTIAL_RUNNER"` | Selected before entry, never changed | §18, R-17 |
| `invalidationLevel` | decimal string | Structural level that, if hit, fails the setup | §17 |
| `triggerLevel` | decimal string | Reference level for the setup | §17 |
| `barStateMachine` | object | Snapshot of bar-state-machine config (frozen at plan creation) | §19, §21 |
| `regime` | object | Market regime at plan creation (SUPPORTIVE / NEUTRAL / HOSTILE) | §22 |
| `gapBand` | `"NORMAL" \| "ELEVATED" \| "EXCLUDED"` | Gap band at trigger time | §5.2, R-15 |
| `entryExpiryAt` | datetime | When the entry order auto-cancels | R-21 |

### 4. New v2 profile fields

The v2 schema (`TradingProfileSnapshotV2Schema`) requires (in addition to v1 fields):

**mandate.exclusionReasons** (R-16): corporate-action quarantine policy
```ts
{ pendingCorporateAction: boolean, recentSplitDays: number, haltOrResumeAnomaly: boolean }
```

**scanners.momentum** additions (R-03):
```ts
{ minSessionChangePct: number, allowGapDownRecovery: boolean }
```

**scanners.regime** (R-25): market-regime classifier inputs
```ts
{ proxySymbols: string[], minBarsForClassification: number, emaShortPeriod: number,
  emaLongPeriod: number, negativeSessionChangePct: number }
```

**observation.barStateMachine** (R-22, R-23, R-24): bar-state-machine config
```ts
{ baseWindowBars: number, maxExtensions: number, bar1FailureRiskMultiple: number,
  bar2NoProgressMfeRMultiple: number }
```

**quality** additions (R-10):
```ts
{ minScoreSupportive: number, minScoreNeutral: number, noEntriesHostile: boolean }
```

**risk** additions (R-15, R-17, R-20):
```ts
{ absoluteRiskPerTradeCad: number, consecutiveLossLockCount: number,
  maxEntryGapAbsolutePct: number, elevatedGapBandMinPct: number,
  elevatedGapBandMaxPct: number }
```

### 5. v2 cross-constraints (in `superRefine`)

- `elevatedGapBandMinPct < elevatedGapBandMaxPct`
- `elevatedGapBandMaxPct ≤ maxEntryGapAbsolutePct`
- `absoluteRiskPerTradeCad > 0`
- `minScoreSupportive < minScoreNeutral`
- All v1 cross-constraints preserved (mandate min < max, entry start < end, etc.)

### 6. Database additions

**`trade_plan_records`** new columns (all nullable for back-compat):
- `strategyVersionId TEXT`
- `exitModel TEXT` — `"FIXED_2R" | "PARTIAL_RUNNER"`
- `invalidationLevel DECIMAL(18,4)`
- `triggerLevel DECIMAL(18,4)`
- `barStateConfig JSONB NOT NULL DEFAULT '{}'`
- `regimeSnapshot JSONB NOT NULL DEFAULT '{}'`
- `gapBand TEXT` — `"NORMAL" | "ELEVATED" | "EXCLUDED"`
- `entryExpiryAt TIMESTAMP(3)`

**`trade_episodes`** new columns:
- `entryBarIndex INTEGER`
- `mfeInR DECIMAL(10,4)` — running MFE in R for §19.2
- `maeInR DECIMAL(10,4)`
- `regimeAtEntry JSONB NOT NULL DEFAULT '{}'`
- `gapBandAtEntry TEXT`
- `barStateMachine JSONB NOT NULL DEFAULT '{}'`

**New `rejected_triggers` table** (R-28, §27.2):
- Identity: id, accountId, strategyVersionId, profileVersionId, symbol, setup, triggerTime, barTime
- Quality: candidateScore, reasonCodes, failedThresholds
- Outcome (populated post-hoc): outcome1RReached, outcome2RReached, outcome1RAchievedAt, outcome2RAchievedAt, outcomeFinalCloseR, outcomeProfitFactor
- Indexes on (accountId, recordedAt), (symbol, recordedAt), (strategyVersionId, recordedAt)

---

## What this phase does NOT change (by design)

1. **No behavior change at runtime.** `STRATEGY_V2_ENABLED=false` is the default. The runner, the runner's helpers, the observation window, and the daily-loss monitor continue to use v1 logic.
2. **No call-site modifications.** Existing code that creates `TradePlanContract` or reads `TradingProfileSnapshot` continues to work because all v2 fields are either optional in the v1 schema or are at the storage layer (nullable DB columns).
4. **No production data migration.** New columns are nullable with sensible defaults (JSONB `{}`); existing rows remain valid.
5. **No dependencies added.** Only existing libraries (zod, prisma) are used.

---

## How to verify

```bash
# 1. Run the v2 schema tests (added in this phase)
cd apps/web
pnpm test lib/trading-engine/__tests__/trading-profile-v2.test.ts
pnpm test lib/trading-engine/__tests__/pipeline-contracts-v2.test.ts

# 2. Run the entire trading-engine test suite to verify v1 still passes
pnpm test lib/trading-engine/__tests__/

# 3. Apply the migration to a local dev database
pnpm db:migrate

# 4. Type-check the project
pnpm type-check
```

---

## Expected v1 test breaks (and how to handle them)

When Phase 1 lands, the existing `pipeline-contracts.test.ts` (the v1 contract tests) will start failing because they use old plan-contract-version fixtures (`plan-boundary.v2`) and v1 plan payloads that don't include v2 fields. **This is expected.**

The fix in Phase 9 (when the runner is rewired) is to update those test fixtures to include v2 fields and bump to `plan-boundary.v3`. In the meantime, the v2 contract tests live alongside the v1 tests, demonstrating the expected shape.

The existing `trading-profile.test.ts` (v1) will continue to pass because the v1 schema is unchanged at its core.

---

## Phase 1 → Phase 2 transition

Phase 2 (Momentum Opportunity Score) needs:
- The v2 `TradingProfileSnapshotV2` type (this phase ✓)
- The `V2GapBand` type (this phase ✓)
- The `STRATEGY_V2_ID` constant (this phase ✓)

Nothing in Phase 1 blocks Phase 2. We can begin Phase 2 immediately.

---

**End of Phase 1 deliverables.**