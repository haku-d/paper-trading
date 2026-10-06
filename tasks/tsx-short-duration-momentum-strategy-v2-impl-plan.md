# TSX Short-Duration Momentum Strategy v2 — Implementation Plan

**Status:** Draft for review
**Strategy version:** `TSX_SHORT_DURATION_MOMENTUM.v2`
**Profile version:** `DEFAULT_TSX_INTRADAY.v2`
**Pipeline contract version:** `trading-engine-contracts.v2`
**Plan contract version:** `plan-boundary.v3`
**Strategy contract version:** `strategy-boundary.v2`
**Quality contract version:** `quality-boundary.v2`

This plan turns the v2 strategy document into a concrete, sequenced set of changes against the existing `paper-trading` codebase. It is written to be **safe to delete parts of**: each phase ships behind a feature flag and is independently reversible.

---

## 1. Goals & Non-Goals

### Goals

1. Encode every v2 strategy rule as deterministic TypeScript logic that a test can hit.
2. Preserve all existing v1 behavior behind the v1 profile version so paper/live users do not see regression.
3. Produce audit-grade journal records for **both executed trades and rejected triggers** so we can measure gate quality.
4. Land a **walk-forward replay harness** that measures out-of-sample R-expectancy per setup, per regime, and per gap band — the single primary metric from §25.
5. Resolve the ambiguities I flagged in the v2 review (A–R) before going live.

### Non-Goals (this document)

- Going live with real capital.
- Adding short-selling.
- Changing the broker integration.
- Adding new exchanges.
- Backporting this strategy to non-TSX symbols.

---

## 2. Existing Surface Area to Reuse (do not rebuild)

These modules already exist and the v2 implementation must **extend**, not replace, them.

| Existing module | v2 use | Notes |
|---|---|---|
| `trading-profile.ts` (Zod schema + default) | Add v2 fields, bump `TRADING_PROFILE_SCHEMA_VERSION` | Use deep-merge fallback already in place |
| `pipeline-contracts.ts` | Bump contract versions; add new schemas (Schemas: `TradePlanContract`, `QualityDecisionContract`) | Reuse existing Zod factories |
| `daily-loss-monitor.ts` | Add `consecutive-loss` lock semantics | Already has kill-switch infrastructure |
| `risk-evaluation.ts` | Add $15 absolute risk cap alongside % cap | Reuse the rejection code registry |
| `risk-policy.ts` | Add `RISK_CONSECUTIVE_LOSS_LOCK` if missing | Existing list is comprehensive |
| `observation-window.ts` | Replace/extend with `bar-state-machine` | Already uses `continuationExtensionsUsed` counter |
| `continuation-gate.ts` | Adjust clauses to match v2 §20; add `noLowerLow` semantics | Pure logic; perfect for unit tests |
| `chart-signal-entry.ts` | Add scoring rubric; add Bar 1 failure entry to its output | Already returns `ChartSignalQualityDecision` |
| `chart-entry-proposal.ts` | Add `exitModel`, `invalidationLevel` to proposal output | Already freezes the proposal |
| `autonomous-chart-signal-runner.ts` | Wire new gates, scoring, regime check | Top-of-pipeline orchestration |
| `autonomous-paper-engine.ts` | Use new state-machine exit reasons | Lifecycle manager |
| `journal.ts` | Add `SIGNAL_REJECTED_AFTER_TRIGGER` event type | Event type enum already exists |
| `trade-candidate-markers.ts` | Source of setup triggers (already emits VWAP reclaim etc.) | Reuse signal stream |
| `rules-analysis.ts` | Use as fallback for VWAP/EMA features | Pure functions, easy to test |
| `xtse-calendar.ts` | Session, entry window, forced-exit time | Already handles Calgary entry |
| `chart-signal-day-replay.ts` | Replay framework — extend with new metrics | Existing harness |
| `historical-replay.ts` | Walk-forward harness | Reuse bar replay |
| `forward-performance.ts` | Per-strategy R-expectancy tracker | Add v2 attribution fields |

---

## 3. v2 Changes Summary (delta from current code)

### 3.1 Profile schema additions

In `trading-profile.ts`, the existing schema is sufficient for most fields. New fields needed:

```ts
observation: {
  // ... existing
  barStateMachine: z.object({
    baseWindowBars: z.number().int().min(1).default(3),         // §19.1-19.3
    maxExtensions: z.number().int().min(0).default(2),          // §19.4
    bar1FailureRiskMultiple: z.number().min(0).default(0.5),    // §19.1
    bar2NoProgressMfeRMultiple: z.number().min(0).default(0.25),// §19.2 / §21
    bar3ContinuationGateRequired: z.boolean().default(true),   // §19.3
  }).strict().default({ ... }),
  profitProtection: { ... }, // already present
}

risk: {
  // ... existing
  absoluteRiskPerTradeCad: nonNegativeNumber.optional(),         // §3.1 ($15 cap)
  consecutiveLossLockCount: z.number().int().nonnegative().default(3), // §3.3
  maxEntryGapAbsolutePct: positiveNumber.default(8),             // §5.2
  elevatedGapBandMinPct: positiveNumber.default(3),              // §5.2
  elevatedGapBandMaxPct: positiveNumber.default(8),              // §5.2
  rejectionRequiredForGapsAboveBand: z.boolean().default(true),  // §5.2
}

quality: {
  // ... existing
  minScoreSupportive: z.number().int().min(0).max(100).default(75), // §22.3
  minScoreNeutral:    z.number().int().min(0).max(100).default(80), // §22.3
  noEntriesHostile:   z.boolean().default(true),                    // §22.3
  // existing minScore kept for back-compat; v2 reads minScoreSupportive/Neutral instead
}

mandate: {
  // ... existing
  // already has price, ADV20, dollar volume — §4.1 satisfied
  exclusionReasons: z.object({                                      // §6.2
    pendingCorporateAction: z.boolean().default(true),
    recentSplitDays: z.number().int().nonnegative().default(5),
    haltOrResumeAnomaly: z.boolean().default(true),
  }).strict().default({ pendingCorporateAction: true, recentSplitDays: 5, haltOrResumeAnomaly: true }),
}

scanners: {
  momentum: {
    // existing
    minSessionChangePct: z.number().finite().nonnegative().default(0.5),  // §8.2
    allowGapDownRecovery: z.boolean().default(true),                       // §8.2
  },
  // new
  regime: z.object({                                                       // §22
    proxySymbols: z.array(z.string()).default(["^GSPTSE", "XIU.TO", "CL.FUT"]),
    minBarsForClassification: z.number().int().positive().default(20),
    emaShortPeriod: z.number().int().positive().default(20),
    emaLongPeriod:  z.number().int().positive().default(50),
    negativeSessionChangePct: z.number().finite().default(-0.3),
  }).strict().default({ proxySymbols: ["^GSPTSE", "XIU.TO", "CL.FUT"], minBarsForClassification: 20,
                        emaShortPeriod: 20, emaLongPeriod: 50, negativeSessionChangePct: -0.3 }),
}
```

### 3.2 Contract additions

In `pipeline-contracts.ts`:

- Bump `STRATEGY_CONTRACT_VERSION` → `strategy-boundary.v2`
- Bump `QUALITY_CONTRACT_VERSION` → `quality-boundary.v2`
- Bump `PLAN_CONTRACT_VERSION` → `plan-boundary.v3`
- Add `MarketRegimeContract` schema (`SUPPORTIVE` / `NEUTRAL` / `HOSTILE` with the deterministic classifier from §22.2)
- Add `exitModel` to `TradePlanContract` (`"FIXED_2R" | "PARTIAL_RUNNER"`) with a strict default `"FIXED_2R"`
- Add `invalidationLevel` and `triggerLevel` to `TradePlanContract`
- Add `barStateMachineConfig` snapshot to `TradePlanContract` (so the plan is immutable per §17)
- Add `gapBand` to `ScannerHitContract` and `SetupSignalContract`

### 3.3 Database additions

In `prisma/schema.prisma`:

- Add columns to `TradePlanRecord`:
  - `exitModel String @default("FIXED_2R")`
  - `invalidationLevel Decimal? @db.Decimal(18,4)`
  - `triggerLevel Decimal? @db.Decimal(18,4)`
  - `barStateConfig Json @default("{}")`
- Add columns to `TradeEpisode`:
  - `entryBarIndex Int?` (the index in the 5-min bar stream where Bar 1 starts)
  - `mfeInR Decimal? @db.Decimal(10,4)` (running MFE in R for §19.2)
  - `maeInR Decimal? @db.Decimal(10,4)` (running MAE in R)
  - `regimeSnapshot Json @default("{}")` (regime at entry)
  - `gapBand String?` (the band from §5.2 at entry)
- Add new model `RejectedTrigger`:
  ```
  model RejectedTrigger {
    id              String   @id @default(cuid())
    accountId       String
    strategyVersionId String
    symbol          String
    setup           String
    triggerTime     DateTime
    barTime         DateTime
    score           Int?
    reasonCodes     String[]
    failedThresholds Json      @default("{}")
    outcomeAfterRejection Json?  // populated by post-hoc replay
    recordedAt      DateTime  @default(now())

    @@index([accountId, recordedAt])
    @@index([symbol, recordedAt])
    @@map("rejected_triggers")
  }
  ```
- Add new enum `ExitModel` to `TradePlanRecord.exitModel`
- Migration file: `prisma/migrations/<timestamp>_v2_strategy/migration.sql`

### 3.4 New modules

| Module | Purpose | Test category |
|---|---|---|
| `lib/trading-engine/momentum-score.ts` | Pure 100-point scoring rubric from §10 | Pure validator |
| `lib/trading-engine/market-regime.ts` | SUPPORTIVE/NEUTRAL/HOSTILE classifier per §22 | Pure + service |
| `lib/trading-engine/bar-state-machine.ts` | Bar 0/1/2/3/4/5 deterministic decision logic per §19 + §21 | Pure |
| `lib/trading-engine/gap-classifier.ts` | Gap bands per §5 | Pure |
| `lib/trading-engine/corp-action-gate.ts` | Quarantine per §6.2 | Service |
| `lib/trading-engine/rejected-trigger-journal.ts` | §27.2 records | Service |
| `lib/trading-engine/strategy-versions.ts` | Version registry; maps `TSX_SHORT_DURATION_MOMENTUM.v2` → profile | Pure |

### 3.5 Modified modules

| File | Change |
|---|---|
| `trading-profile.ts` | Schema additions per §3.1 above; bump default profile to `DEFAULT_TSX_INTRADAY.v2` with all v2 fields filled from §28 |
| `pipeline-contracts.ts` | Bump versions, add `MarketRegimeContract`, extend `TradePlanContract` |
| `daily-loss-monitor.ts` | Add consecutive-loss monitor parallel to daily-loss; both write to `EngineKillSwitch` |
| `risk-evaluation.ts` | Apply absolute $15 risk cap; check `consecutiveLossLock` active |
| `chart-signal-entry.ts` | Add scoring rubric output (factors + total) to `evaluateChartSignalQuality` |
| `chart-entry-proposal.ts` | Add `exitModel`, `invalidationLevel`, `triggerLevel` to proposal |
| `autonomous-chart-signal-runner.ts` | Wire regime gate, gap filter, corp-action gate, scoring, plan building |
| `autonomous-paper-engine.ts` | Wire new state machine for exit decisions |
| `observation-window.ts` | Replace narrative continuation logic with new `bar-state-machine.ts` calls |
| `continuation-gate.ts` | Update clauses to match §20 exactly; add volume + headroom clauses |
| `journal.ts` | Add `SIGNAL_REJECTED_AFTER_TRIGGER` event type and helper |
| `rules-analysis.ts` | Add `calculateRegimeFeatures(bars, dailyBars)` for §22.1 |

---

## 4. Phased Rollout

The plan is split into 9 phases. Each phase:

- Touches disjoint files where possible
- Lands behind a feature flag (`STRATEGY_V2_ENABLED`) for safe rollback
- Adds unit tests for new pure logic
- Ends with a deployable, runnable state

### Phase 0 — Spike & design lockdown (no merge)

**Goal:** Resolve all the remaining ambiguities from the v2 review before coding.

**Tasks:**

1. **Decide the rule priority order interaction with daily loss lock.** When `dailyLossLockActive=true` and a setup is currently triggered, does an exit continue? v2 §2 ranks `Daily/session risk lock` above `Profit target`. Confirm: existing positions **continue to obey their protective stops** even when the daily lock is active (current `daily-loss-monitor.ts` already does this).
2. **Define `structural low`** for §20 (item F in v2 review). Use **the low of the immediately prior completed 5-min bar**.
3. **Define `qualifying compressed range`** for Setup E (item E). Use **last 8 bars, range ≤ 1.0 × ATR14**.
4. **Define `established intraday uptrend`** for Setup D (item D). Use **higher-high/higher-low sequence since open AND pullback within 0.5 × ATR14 of EMA20**.
5. **Define VWAP Reclaim depth** (item C). Use **prior close at least 0.25 × ATR14 below VWAP**.
6. **Replace §20's "irrational" clause** (item G). Use: *"If remaining target ≤ 1.0R AND current R ≥ +1.5R, exit."*
7. **Document exit-model selection rules.** Model F is the default for v2. Model P is opt-in only. No in-trade switching.
8. **Add `strategyVersionId` to every journal record.** Required for §27 metrics.

**Deliverable:** A 1-page `v2-resolved-ambiguities.md` addendum that supersedes ambiguous phrases.

**Exit criteria:** Each of items 1–8 has a written, testable rule with an example.

---

### Phase 1 — Schema, contracts, migrations

**Goal:** Land the data-layer changes without behavior change.

**Tasks:**

1. Bump `TRADING_PROFILE_SCHEMA_VERSION` to `trading-profile.v2`.
2. Add v2 profile fields to Zod schema in `trading-profile.ts` (no default values yet — leave them `undefined`).
3. Add new schemas to `pipeline-contracts.ts` and bump versions.
4. Update Prisma schema with new columns and `RejectedTrigger` model.
5. Write migration: `prisma/migrations/<ts>_v2_strategy/migration.sql`.
6. Run `pnpm db:migrate` and verify the dev DB.
7. Update `TradingProfileSnapshotSchema` parsing tests with a v2 fixture.
8. Add a `resolveTradingProfileVersion(v2)` helper to `trading-profile.ts` that asserts the loaded profile has v2 fields (else fall back to v1).

**Tests:**

- `lib/trading-engine/__tests__/trading-profile-v2.test.ts`:
  - Default v2 profile parses with all required fields
  - Old v1 profile fails closed (does not silently upgrade)
  - Missing fields trigger Zod errors with specific messages

**Feature flag:** `STRATEGY_V2_ENABLED` (off by default). When off, `trading-profile.ts` continues to return v1 defaults.

**Exit criteria:**
- `pnpm type-check` passes
- `pnpm test lib/trading-engine/__tests__/trading-profile-v2.test.ts` passes
- Migration runs cleanly in dev

---

### Phase 2 — Momentum Opportunity Score (pure logic)

**Goal:** Implement the 100-point scoring rubric from §10 as a deterministic pure function.

**New module:** `lib/trading-engine/momentum-score.ts`

**Public API:**

```ts
export type MomentumScoreInput = Readonly<{
  atrPct: number | null;                    // §10.1
  rvol: number | null;                      // §10.2
  trend: Readonly<{
    priceAboveVwap: boolean;
    priceAboveEma20: boolean;
    ema20AboveEma50: boolean;
    vwapReclaimTrigger: boolean;            // §10.3 (special case for VWAP Reclaim)
  }>;
  structure: Readonly<{
    clearReferenceLevel: boolean;           // §10.4
    levelRespectedByPriorBars: boolean;
    structuralStopFitsAtrLimits: boolean;
    sufficientHeadroom: boolean;
  }>;
  triggerCandle: Readonly<{
    closeLocationValue: number;              // close-to-bar location, 0..1
    isBullish: boolean;
    closesBeyondRequiredLevel: boolean;
    volumeGreaterThanPrior: boolean | null;
    upperRvolNeeded: boolean;                // volume gate for v1 default — preserved
  }>;
  execution: Readonly<{
    spreadBps: number;
    orderNotionalPctOfFiveMinBarVolume: number;
  }>;
}>;

export type MomentumScore = Readonly<{
  total: number;                            // 0..100
  factors: ReadonlyArray<{
    name: "volatility" | "relative_volume" | "trend_alignment" | "structure_quality" | "trigger_quality" | "execution_quality";
    score: number;
    max: number;
    reasons: ReadonlyArray<string>;
  }>;
  band: "A_PLUS" | "A" | "WATCH" | "IGNORE";
  minScoreForRegime: (regime: MarketRegime) => number; // §22.3 lookup
}>;

export function computeMomentumScore(input: MomentumScoreInput): MomentumScore;
```

**Tests** (`lib/trading-engine/__tests__/momentum-score.test.ts`):

| Case | Expected |
|---|---|
| ATR% = 0.40 | volatility = 8 |
| ATR% = 0.80 | volatility = 20 |
| ATR% = 2.5 | volatility = 8 |
| RVOL = 1.0 | relative_volume = 0 |
| RVOL = 3.5 | relative_volume = 20 |
| All 3 trend conditions true | trend_alignment = 15 |
| Only 1 trend condition true | trend_alignment = 5 |
| VWAP Reclaim trigger + price > VWAP | trend_alignment gets VWAP credit (§10.3 special case) |
| All 4 structure conditions true | structure_quality = 20 |
| Trigger closeLocation = 0.10 (lower 35%) | trigger_quality partial credit |
| Spread = 22 bps | execution = 0 (ineligible) |
| Order notional = 1.5% bar volume | execution = 0 (resize/reject) |
| Total = 87 | band = A_PLUS |
| Total = 75 | band = A |
| Total = 65 | band = WATCH |
| Total = 50 | band = IGNORE |
| Empty inputs | score = 0, band = IGNORE, no NaN |
| `minScoreForRegime(SUPPORTIVE)` returns 75 |  |
| `minScoreForRegime(NEUTRAL)` returns 80 |  |
| `minScoreForRegime(HOSTILE)` returns Infinity (blocks) |  |

**Wire-up:** Add `factors` to `ChartSignalQualityDecision.factors` (extend existing schema, default empty for v1).

**Exit criteria:**
- All table tests pass
- Coverage ≥ 95% on `momentum-score.ts`
- No imports from `@/lib/db` or any I/O module — pure only

---

### Phase 3 — Market Regime Classifier

**Goal:** Implement §22 deterministic classifier as a pure function on top of a bar stream.

**New module:** `lib/trading-engine/market-regime.ts`

**Public API:**

```ts
export type MarketRegime = "SUPPORTIVE" | "NEUTRAL" | "HOSTILE";

export type MarketRegimeInput = Readonly<{
  bars: ReadonlyArray<{ time: number; open: number; high: number; low: number; close: number; volume: number }>;
  emaShort: number;                         // precomputed
  emaLong: number;                          // precomputed
  vwap: number | null;
  openingRangeLow: number;
  openingRangeHigh: number;
  sessionOpenPrice: number;                  // for §22.2 negative momentum definition
  currentPrice: number;
}>;

export type MarketRegimeDecision = Readonly<{
  regime: MarketRegime;
  score: number;                            // for diagnostics
  reasons: ReadonlyArray<string>;
  inputs: MarketRegimeInput;                // for journal
}>;

export function classifyMarketRegime(input: MarketRegimeInput): MarketRegimeDecision;

export function regimeGate(regime: MarketRegime, score: number, profileMinScores: { supportive: number; neutral: number }): {
  allowed: boolean;
  reasonCode: "REGIME_HOSTILE_NO_ENTRY" | "REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD" | "REGIME_SUPPORTIVE_SCORE_BELOW_THRESHOLD" | "REGIME_PASS";
};
```

**Tests** (`lib/trading-engine/__tests__/market-regime.test.ts`):

| Case | Setup | Expected |
|---|---|---|
| SUPPORTIVE | price > VWAP, price > EMA20, EMA20 ≥ EMA50 | regime = SUPPORTIVE |
| Not HOSTILE only | price < VWAP but EMA20 > EMA50, session change = +0.5% | regime = NEUTRAL |
| HOSTILE — opening-range break | price below opening-range low AND price below VWAP | HOSTILE |
| HOSTILE — trend break | price < VWAP, EMA20 < EMA50, session change = -1.0% | HOSTILE |
| HOSTILE neg session | current price < session open | HOSTILE |
| SUPPORTIVE → NEUTRAL → SUPPORTIVE progression | walk-through | classifier is deterministic, no state |
| `regimeGate(HOSTILE, anything)` | always blocked | allowed = false |
| `regimeGate(SUPPORTIVE, 74, {supportive: 75, neutral: 80})` | score just below | rejected with reason code |
| `regimeGate(NEUTRAL, 80, {supportive: 75, neutral: 80})` | exactly meets | passed |
| `regimeGate(NEUTRAL, 79, ...)` | just below | rejected |

**Wire-up:** `rules-analysis.ts` gets a new `calculateRegimeFeatures(bars)` helper that produces the inputs.

**Exit criteria:**
- Pure (no I/O)
- All tests pass
- `rules-analysis.ts` test suite still passes

---

### Phase 4 — Bar State Machine

**Goal:** Implement §19 and §21 deterministic decision logic.

**New module:** `lib/trading-engine/bar-state-machine.ts`

**Public API:**

```ts
export type BarState = "BAR_0" | "BAR_1" | "BAR_2" | "BAR_3" | "BAR_4" | "BAR_5";

export type BarStateMachineConfig = Readonly<{
  baseWindowBars: 3;
  maxExtensions: 2;
  bar1FailureRiskMultiple: 0.5;
  bar2NoProgressMfeRMultiple: 0.25;
}>;

export type BarStateMachineInput = Readonly<{
  entryFillPrice: Decimal | number;
  entryFilledAtMs: number;
  riskPerShare: number;                     // |entry - stop|
  currentBar: { time: number; open: number; high: number; low: number; close: number; volume: number };
  barsSinceEntry: ReadonlyArray<{ time: number; high: number; low: number; close: number; volume: number }>;
  setupInvalidationLevel: number;
  triggerLevel: number;
  mfeInR: number;                           // running MFE in R-multiples
  extensionsUsed: number;
  regimeAtEntry: MarketRegime;
  vwap: number | null;
  config: BarStateMachineConfig;
}>;

export type BarStateMachineDecision =
  | { action: "HOLD"; barState: BarState; reasons: string[] }
  | { action: "EXTEND"; barState: BarState; newDeadlineMs: number; reasons: string[] }
  | { action: "EXIT"; barState: BarState; exitReason: BarExitReason; reasons: string[] };

export type BarExitReason =
  | "BAR_1_FAILURE_SETUP_INVALIDATION"
  | "BAR_1_FAILURE_RISK_MULTIPLE"            // close ≤ entry − 0.5R
  | "BAR_1_FAILURE_TRIGGER_REVERSED"
  | "BAR_2_NO_PROGRESS"                      // MFE < 0.25R AND close ≤ entry
  | "BAR_3_CONTINUATION_FAILED"
  | "BAR_5_TIME_STOP"
  | "PROTECTIVE_STOP_EXECUTED"               // external hard stop — passed in
  | "TARGET_REACHED"                         // passed in from execution layer
  | "END_OF_DAY_FORCED_EXIT";

export function decideBarAction(input: BarStateMachineInput): BarStateMachineDecision;
```

**Tests** (`lib/trading-engine/__tests__/bar-state-machine.test.ts`):

This is the most important module — exhaustive table tests for every decision boundary.

| Bar state | Setup inv. hit? | MFE | Close | Extensions used | Decision |
|---|---|---|---|---|---|
| Bar 0 (trigger close — pre-entry) | n/a | n/a | n/a | 0 | (not yet an entry — caller decides entry) |
| Bar 1 | no | n/a | close > entry | 0 | HOLD |
| Bar 1 | yes | n/a | n/a | 0 | EXIT (BAR_1_FAILURE_SETUP_INVALIDATION) |
| Bar 1 | no | n/a | close ≤ entry − 0.5R | 0 | EXIT (BAR_1_FAILURE_RISK_MULTIPLE) |
| Bar 1 | trigger reversed | n/a | n/a | 0 | EXIT (BAR_1_FAILURE_TRIGGER_REVERSED) |
| Bar 2 | no | 0.10R | close > entry | 0 | HOLD |
| Bar 2 | no | 0.20R | close ≤ entry | 0 | EXIT (BAR_2_NO_PROGRESS) |
| Bar 2 | no | 0.30R | close ≤ entry | 0 | HOLD (MFE exceeds 0.25R threshold) |
| Bar 3 | no | 1.0R | continuation gate passes | 0 | EXTEND (1 bar) |
| Bar 3 | no | 0.5R | continuation gate fails | 0 | EXIT (BAR_3_CONTINUATION_FAILED) |
| Bar 4 | no | 1.5R | continuation gate passes | 1 | EXTEND (1 bar) |
| Bar 4 | no | 0.5R | continuation gate fails | 1 | EXIT (BAR_3_CONTINUATION_FAILED) |
| Bar 5 | n/a | n/a | n/a | 2 | EXIT (BAR_5_TIME_STOP) |
| Bar 3 | continuation gate passes | 2 | extensionsUsed = 2 | 2 | EXIT (BAR_3_CONTINUATION_FAILED with reason "max extensions reached") |

**Tests for §21 time-stop interactions:**

| Bar state | MFE | Close | Decision |
|---|---|---|---|
| Bar 1 | n/a | close ≤ entry − 0.5R | EXIT (this is also bar 1 failure) |
| Bar 2 | MFE < 0.25R | close ≤ entry | EXIT (BAR_2_NO_PROGRESS — early no-progress) |
| Bar 3 | any | continuation gate fails | EXIT (BAR_3 — base time stop) |
| Bar 5 | any | n/a | EXIT (BAR_5 — maximum time stop) |

**Exit criteria:**
- All table tests pass
- 100% branch coverage
- No `Date.now()` calls — function is pure given a clock input

---

### Phase 5 — Gap & Corporate-Action Gates

**Goal:** Implement §5 and §6.

**New modules:**

- `lib/trading-engine/gap-classifier.ts` — pure
- `lib/trading-engine/corp-action-gate.ts` — service (queries Prisma for splits/halts)

**Public API (gap-classifier):**

```ts
export type GapBand = "NORMAL" | "ELEVATED" | "EXCLUDED";

export type GapDecision = Readonly<{
  gapPct: number;                           // signed
  absoluteGapPct: number;
  band: GapBand;
  allowed: boolean;
  elevatedRiskNote: string | null;
}>;

export function classifyGap(input: {
  todayOpen: number;
  priorClose: number;
  config: { elevatedMinPct: number; elevatedMaxPct: number; exclusionPct: number };
}): GapDecision;
```

**Public API (corp-action-gate):**

```ts
export type CorpActionDecision = Readonly<{
  excluded: boolean;
  reasons: string[];
  resumeEligibleAt: Date | null;
}>;

export async function evaluateCorpActionGate(input: {
  symbol: string;
  asOf: Date;
  config: { pendingCorporateAction: boolean; recentSplitDays: number; haltOrResumeAnomaly: boolean };
}): Promise<CorpActionDecision>;
```

**Wire-up:**

- `chart-market-snapshot.ts` calls `classifyGap` and stores the result in `MarketSnapshot`
- `corporate-action-quarantine.ts` (new module) wraps `MarketInstrument` lookups
- `autonomous-chart-signal-runner.ts` rejects symbols where `CorpActionDecision.excluded`

**Tests:**

- `lib/trading-engine/__tests__/gap-classifier.test.ts`:
  - gap = +0.5% → NORMAL
  - gap = +5% → ELEVATED, allowed = true
  - gap = +9% → EXCLUDED, allowed = false
  - gap = -3% → ELEVATED (direction is context, not signal)
  - gap = -10% → EXCLUDED
- `lib/trading-engine/__tests__/corp-action-gate.test.ts` (Postgres-backed):
  - Symbol with split 3 days ago → excluded
  - Symbol with pending dividend → still allowed (only splits/restructure count)
  - Symbol halted → excluded

**Exit criteria:**
- Pure gap classifier passes 100%
- Postgres-backed corp-action gate passes against a known fixture

---

### Phase 6 — Daily-loss + Consecutive-loss Locks (independent triggers)

**Goal:** Implement §3.2 + §3.3 + §3.4 as two independent locks.

**Change in `daily-loss-monitor.ts`:**

Add a sibling function:

```ts
export async function monitorConsecutiveLosses(input: {
  accountId: string;
  sessionId: string;
  thresholdCount: number;
}): Promise<ConsecutiveLossMonitorResult>;
```

**Logic:**

- Read `DailyRiskState.consecutiveLosses` for current session
- If `consecutiveLosses >= thresholdCount`, activate `EngineKillSwitch` with reason code `ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED`
- Both monitors (`monitorAccountDailyLoss` and `monitorConsecutiveLosses`) can fire — first one to write the kill switch wins; the other no-ops
- Both reset at next session

**Wire-up:**

- `autonomous-paper-engine.ts` calls both monitors after every close
- Both write to `EngineKillSwitch` (existing model — new reason code)

**New reason code** in `pipeline-contracts.ts`:

```ts
ENGINE_DAILY_LOSS_LIMIT_EXCEEDED = "ENGINE_DAILY_LOSS_LIMIT_EXCEEDED"  // existing
ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED = "ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED"  // new
```

**Tests:**

- `lib/trading-engine/__tests__/daily-loss-monitor.test.ts` (existing, may need expansion)
- New `lib/trading-engine/__tests__/consecutive-loss-monitor.test.ts`:
  - 2 consecutive losses → no lock
  - 3 consecutive losses → kill switch activated
  - 3 losses with one winning trade in middle → no lock
  - Both daily-loss and consecutive-loss activated simultaneously → both kill-switch records exist, both are honored

**Exit criteria:**
- Existing daily-loss tests still pass
- New tests pass
- Conflict-resolution §3.4 behavior verified

---

### Phase 7 — Trade-plan field extensions & wiring

**Goal:** Make every trade plan a complete, immutable v2 record (§17).

**Tasks:**

1. Update `chart-entry-proposal.ts` to compute:
   - `exitModel` from a profile field (default `"FIXED_2R"`)
   - `invalidationLevel` per setup (see Phase 0 spike for definitions)
   - `triggerLevel` per setup
   - `barStateMachineConfig` snapshot from profile
2. Extend `TradePlanContract` with these new required fields.
3. Update `trade-planning.ts` to populate them.
4. Update Prisma write paths to store them in the new columns.

**Tests:**

- `lib/trading-engine/__tests__/trade-planning-v2.test.ts`:
  - Plan with all 21 v2 fields can be persisted
  - Plan missing `exitModel` is rejected at construction
  - Plan missing `invalidationLevel` is rejected
  - Plan mutating fields after persistence is impossible (idempotency keys checked)

**Exit criteria:**
- New fields persist
- v1 plans (without these fields) are rejected by v2 contract parser
- v1 code paths still work (read fields as optional when loading old plans)

---

### Phase 8 — Journal extensions (rejected triggers + outcome tracking)

**Goal:** Implement §27.2 and add outcome tracking per my review item I.

**Tasks:**

1. Add `RejectedTrigger` model (Phase 1 created it; Phase 8 populates it).
2. New module: `lib/trading-engine/rejected-trigger-journal.ts`
   - `recordRejectedTrigger(input)` writes a `RejectedTrigger` row
3. New helper: `populateRejectedTriggerOutcomes(symbol, from, to)` — runs after the session, fetches bars and computes:
   - Did price reach +1R within 3 bars after trigger?
   - Did price reach +2R within 3 bars?
   - Final profit factor of the rejected cohort
4. Add `SIGNAL_REJECTED_AFTER_TRIGGER` event type to `EngineJournalEntry` payload schema.
5. Daily end-of-job calls `populateRejectedTriggerOutcomes` for the session.

**Tests:**

- `lib/trading-engine/__tests__/rejected-trigger-journal.test.ts`:
  - Recording a rejection writes a row
  - Outcome populator correctly identifies "+1R within 3 bars" wins
  - Duplicate triggers dedupe correctly

**Exit criteria:**
- All rejected triggers are recorded with `reasonCodes` and `failedThresholds`
- Outcome computation produces MAE/MFE/reached+1R/reached+2R for each cohort
- `daily-engine-report.ts` includes the rejected-trigger cohort analysis

---

### Phase 9 — Wire everything into the runner

**Goal:** Wire all new modules into `autonomous-chart-signal-runner.ts` so v2 produces a complete pipeline end-to-end.

**Order of operations in the runner:**

```
1. Load data (existing)
2. Hard mandate gate (existing)
3. Corporate-action gate (new — Phase 5)
4. Gap classifier + band check (new — Phase 5)
5. Volatility + RVOL filter (existing)
6. Market regime classifier + regime gate (new — Phase 3)
7. Momentum Opportunity Score (new — Phase 2)
8. Setup detection (existing — `trade-candidate-markers.ts`)
9. WATCHING → TRIGGERED state machine (existing)
10. Quality decision + score-based rejection (extended — Phase 2)
11. Risk evaluation with absolute $15 cap + consecutive-loss lock (extended — Phase 6)
12. Trade plan with exitModel, invalidationLevel, triggerLevel (new — Phase 7)
13. Entry (existing)
14. Bar State Machine for exits (new — Phase 4)
15. Journal rejected triggers (new — Phase 8)
```

**Tasks:**

1. Add a `strategyVersionId` resolver helper:
   ```ts
   export function resolveStrategyVersion(symbol: string, profile: TradingProfileSnapshot): string;
   ```
   Returns `"TSX_SHORT_DURATION_MOMENTUM.v2"` if `STRATEGY_V2_ENABLED=true`, else `"TSX_SHORT_DURATION_MOMENTUM.v1"`.
2. Thread `strategyVersionId` through every contract.
3. Gate all v2 behavior behind `STRATEGY_V2_ENABLED`. When off, runner behaves identically to today.
4. Wire the regime classifier so a HOSTILE regime sets a hard "no entries" before scoring.

**Tests:**

- `lib/trading-engine/__tests__/autonomous-chart-signal-runner-v2.test.ts`:
  - Full pipeline trace, v2 enabled, regime SUPPORTIVE → produces plan with v2 fields
  - Regime HOSTILE → no plan emitted
  - Gap >8% → no plan emitted
  - Score below 75 in SUPPORTIVE → no plan emitted
  - Consecutive-loss lock active → no plan emitted even with passing signal
  - v1 disabled flag → runner produces v1 plan (no v2 fields)

**Exit criteria:**
- All integration tests pass
- `STRATEGY_V2_ENABLED=false` reproduces v1 behavior exactly (snapshot test on a known fixture)

---

### Phase 10 — Replay & walk-forward harness (the measurement phase)

**Goal:** Implement §26 + §25. Produce out-of-sample R-expectancy per setup.

**New module:** `lib/trading-engine/walk-forward-replay.ts`

**Public API:**

```ts
export type WalkForwardConfig = Readonly<{
  trainingWindowTrades: number;             // e.g. 30
  testWindowTrades: number;                 // e.g. 30
  totalTrades: number;                      // walk-forward dataset size
  stepTrades: number;                       // e.g. 10
  setupFilter: ReadonlyArray<"BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK">;
  exitModelFilter: "FIXED_2R" | "PARTIAL_RUNNER" | "ALL";
  regimeFilter: ReadonlyArray<MarketRegime>;
  gapBandFilter: ReadonlyArray<GapBand>;
}>;

export type WalkForwardFold = Readonly<{
  foldIndex: number;
  trainingPeriod: { from: Date; to: Date };
  testPeriod: { from: Date; to: Date };
  testResults: WalkForwardTestResults;
}>;

export type WalkForwardTestResults = Readonly<{
  tradeCount: number;
  expectancyInR: number;
  profitFactor: number;
  winRate: number;
  averageWinnerR: number;
  averageLoserR: number;
  medianR: number;
  averageHoldingBars: number;
  mae: number;
  mfe: number;
  pctReached1RWithin3Bars: number;
  pctReached2RWithin3Bars: number;
  pctClosedByBar1Failure: number;
  pctClosedByBar2NoProgress: number;
  pctClosedByBar3TimeStop: number;
  pctExtendedOnce: number;
  pctExtendedTwice: number;
  pnlDollars: number;
}>;

export async function runWalkForward(input: {
  config: WalkForwardConfig;
  replayData: ReplayTrade[];
}): Promise<{
  folds: WalkForwardFold[];
  aggregate: WalkForwardTestResults;
  stability: { expectancyStdDev: number; perFoldProfitFactors: number[] };
}>;
```

**Tasks:**

1. Reuse `historical-replay.ts` for bar replay
2. Reuse `forward-performance.ts` for per-trade metric computation
3. Add: `WalkForwardReplay` to `backtest-cli.ts`
4. Add metric export to `daily-engine-report.ts`
5. Add §31's full metric list to the report (per-setup, per-regime, per-gap-band, per-time-of-day)

**Tests:**

- `lib/trading-engine/__tests__/walk-forward-replay.test.ts`:
  - Synthetic trade stream of 100 trades → produces folds
  - Single fold's metrics match direct `computeMetrics` output
  - Aggregate stability is computed correctly

**Exit criteria:**
- Walk-forward harness runs end-to-end on existing replay data
- Produces per-setup R-expectancy table matching §29's example format

---

### Phase 11 — Daily/forward performance reporting (§27.3 + §31)

**Goal:** Implement end-of-day and rolling performance reports.

**Tasks:**

1. Extend `daily-engine-report.ts`:
   - Per-setup performance table
   - Per-exit-Mode performance table
   - Per-regime performance table
   - Per-gap-band performance table
   - Time-of-day buckets
   - % reached +1R/+2R within 3 bars
   - % closed by Bar 1 failure, Bar 2 no-progress, Bar 3 time stop
   - % that received continuation extension
   - Rejected-trigger cohort analysis (Phase 8)
2. Add a rolling 30-trade expectancy series to `forward-performance.ts`.
3. Add the §31 secondary metrics to journal payloads.

**Tests:**

- `lib/trading-engine/__tests__/daily-engine-report-v2.test.ts`:
  - All §27.3 fields are populated for a known dataset
  - Rejected-trigger cohort outcome aggregation is correct

**Exit criteria:**
- Report includes every metric from §27.3 + §31
- All numbers reconcile with the underlying trade journal entries

---

### Phase 12 — Paper-trading & promotion to live

**Goal:** Run the strategy in paper mode for 20–30 trading sessions, validate, then promote.

**Tasks:**

1. Set `STRATEGY_V2_ENABLED=true` for the paper account profile.
2. Run for 20 sessions, monitoring:
   - Out-of-sample expectancy (must be > 0 in R)
   - Per-setup performance (must be ≥100 trades for stable stats)
   - Regime classifier stability (manually verify on a few days)
   - Rejected-trigger cohort analysis (do rejected triggers actually underperform?)
3. Write `promotion-gatherer.ts` evidence bundle.
4. Run `promotion.ts` evaluation.
5. If evidence passes the §31 success metrics, flip to live with the same profile version.

**Promotion criteria (§31):**

- Out-of-sample R-expectancy > 0 with >100 trades
- Profit factor > 1.3
- Max drawdown < 10% of account
- At least one setup with >100 trades showing positive expectancy
- Rejected-trigger cohort must underperform the executed cohort (otherwise gates are too loose)

**Exit criteria:**
- 30 paper-trading sessions complete
- Promotion criteria evaluated
- Decision documented in `promotion-decision.md`

---

## 5. Sequencing & Dependencies

```
Phase 0 (Spike)         ──┐
                          ├──> Phase 1 (Schema) ──> Phase 2 (Score) ──┐
                          │                                          │
                          │                       Phase 3 (Regime) ──┤
                          │                                          │
                          │                       Phase 4 (Bar SM) ──┤
                          │                                          │
                          │                       Phase 5 (Gap+Corp) ─┤
                          │                                          │
                          │                       Phase 6 (Loss Locks)┤
                          │                                          ↓
                          │                                  Phase 7 (Plan fields)
                          │                                          ↓
                          │                                  Phase 8 (Journal)
                          │                                          ↓
                          │                                  Phase 9 (Wire runner)
                          │                                          ↓
                          │                                  Phase 10 (Walk-forward)
                          │                                          ↓
                          │                                  Phase 11 (Reporting)
                          │                                          ↓
                          └─────────────────────────────────> Phase 12 (Paper trade)
```

**Critical-path ordering:**

1. Phase 0 first (resolve ambiguities)
2. Phases 2, 3, 4, 5, 6 are independent and can be parallelized
3. Phase 7 depends on 2 (uses score), 3 (uses regime)
4. Phase 8 depends on Phase 7 (needs plans to exist for journal)
5. Phase 9 depends on everything else
6. Phases 10–12 are sequential and external

**Estimated size:**

| Phase | New files | Modified files | New test files | Lines (approx) |
|---|---:|---:|---:|---:|
| 0 | 0 | 0 | 0 | 200 (doc) |
| 1 | 1 | 3 | 1 | ~600 |
| 2 | 1 | 1 | 1 | ~500 |
| 3 | 1 | 1 | 1 | ~400 |
| 4 | 1 | 1 | 1 | ~700 |
| 5 | 2 | 2 | 2 | ~500 |
| 6 | 0 | 1 | 1 | ~300 |
| 7 | 0 | 3 | 1 | ~400 |
| 8 | 1 | 1 | 1 | ~300 |
| 9 | 0 | 3 | 1 | ~400 |
| 10 | 1 | 1 | 1 | ~600 |
| 11 | 0 | 2 | 1 | ~400 |
| 12 | 0 | 0 | 0 | n/a (ops) |

**Total:** ~9 new modules, ~19 modified modules, ~12 new test files, ~5300 lines including tests.

---

## 6. Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Profile bump breaks existing paper users | Medium | Medium | Feature flag `STRATEGY_V2_ENABLED`; v1 profile remains loadable; deep-merge fallback already in place |
| Walk-forward produces negative expectancy | High | High (no live trade) | Expected outcome — that's the point. Don't promote to live. |
| Regime classifier is wrong on real data | Medium | High | Manual review on first 5 sessions; refine §22 inputs based on outcomes |
| Bar 1 failure fires too often | Medium | Medium | Test with replay data; the rule is deterministic, so this is a calibration issue not a bug |
| Rejected-trigger journal fills DB | Low | Low | Add TTL/archival policy in a later phase |
| Consecutive-loss lock and daily-loss lock conflict | Low | Medium | Conflict resolution §3.4 written into both monitors |
| Migration breaks in production | Medium | High | Test migration on a copy of prod data first; feature flag means no runtime impact even if migration runs |
| v2 plan immutability breaks existing replays | Low | Medium | Old plans remain readable; new plans are strict |

---

## 7. Success Metrics (from §31)

These are the metrics that determine promotion (Phase 12):

| Metric | Target | 
|---|---|
| Out-of-sample R-expectancy (after costs) | > 0 |
| Profit factor | > 1.3 |
| Max drawdown | < 10% of account |
| Win rate | context-dependent (≥35% for 2R target) |
| Avg winner / avg loser (R) | > 1.5 |
| % reaching +1R within 3 bars | context-dependent |
| % reaching +2R within 3 bars | context-dependent |
| Per-setup R-expectancy | ≥1 setup > 0.05R after 100+ trades |
| % closed by Bar 1 failure | tracked |
| % closed by Bar 3 time stop | tracked |

---

## 8. Out of Scope (deferred)

These items are intentionally **not** in this plan and will be revisited after Phase 12:

- Short-selling (deferred until v2 long-only is validated)
- US market expansion
- Intraday options strategies
- ML-based score weighting
- Real-time adaptive regime thresholds
- Multi-account portfolio aggregation

---

## 9. Documentation Deliverables

Alongside code changes:

1. **Update `tasks/tsx-short-duration-momentum-strategy-v2.md`** with the resolved ambiguities from Phase 0 (replace narrative §20 irrational clause, etc.)
2. **`tasks/strategy-v2-architecture.md`** — single-page architecture diagram showing data flow from mandate → scoring → plan → state machine → exit
3. **`tasks/promotion-checklist-v2.md`** — Phase 12 criteria, sign-off form
4. **`apps/web/docs/strategy-v2.md`** — developer-facing doc that maps strategy sections to code modules

---

## 10. Open Questions for User

These need answers before Phase 0 completes:

1. **Walk-forward dataset source**: should we use existing `historical-replay.ts` data (limited to whatever history is cached) or fetch new data for the walk-forward? Recommend: fetch fresh data for the test period (cleaner experiment).
2. **Number of paper-trading sessions before promotion**: §30 says "12", §33 says "20–30". Recommendation: **20 sessions minimum** before any live promotion discussion.
3. **Promotion policy**: live trading should it be on the same profile as paper (DEFAULT_TSX_INTRADAY.v2) or a separate `LIVE.v2` profile? Recommendation: separate `LIVE.v2` profile with the same parameters, for audit clarity.
4. **Strategy-version identifier** string: my proposal is `TSX_SHORT_DURATION_MOMENTUM.v2`. Confirm naming convention matches the team's other strategies.
5. **§20 "irrational" clause replacement**: my proposal is "remaining target ≤ 1.0R AND current R ≥ +1.5R". Confirm.
6. **Gap-band definition for "elevated risk"**: my proposal is 3% ≤ |gap| ≤ 8%. Confirm.
7. **VWAP Reclaim depth**: my proposal is "prior close at least 0.25 × ATR14 below VWAP". Confirm.
8. **Compression definition**: my proposal is "last 8 bars, range ≤ 1.0 × ATR14". Confirm.

---

## Appendix A — File-by-file change matrix

| File | Phase | Change |
|---|---|---|
| `tasks/tsx-short-duration-momentum-strategy-v2.md` | 0 | Resolve ambiguities |
| `apps/web/lib/trading-engine/trading-profile.ts` | 1 | Schema additions |
| `apps/web/lib/trading-engine/pipeline-contracts.ts` | 1 | Version bumps + new schemas |
| `apps/web/prisma/schema.prisma` | 1 | New columns + RejectedTrigger model |
| `apps/web/prisma/migrations/<ts>_v2_strategy/migration.sql` | 1 | Migration |
| `apps/web/lib/trading-engine/momentum-score.ts` | 2 | NEW |
| `apps/web/lib/trading-engine/chart-signal-entry.ts` | 2 | Wire scoring rubric |
| `apps/web/lib/trading-engine/market-regime.ts` | 3 | NEW |
| `apps/web/lib/trading-engine/rules-analysis.ts` | 3 | Add regime features helper |
| `apps/web/lib/trading-engine/bar-state-machine.ts` | 4 | NEW |
| `apps/web/lib/trading-engine/observation-window.ts` | 4 | Replace narrative logic |
| `apps/web/lib/trading-engine/continuation-gate.ts` | 4 | Update clauses |
| `apps/web/lib/trading-engine/gap-classifier.ts` | 5 | NEW |
| `apps/web/lib/trading-engine/corp-action-gate.ts` | 5 | NEW |
| `apps/web/lib/trading-engine/daily-loss-monitor.ts` | 6 | Add consecutive-loss monitor |
| `apps/web/lib/trading-engine/risk-evaluation.ts` | 6 | Add absolute cap + consec-loss lock check |
| `apps/web/lib/trading-engine/trade-planning.ts` | 7 | Add v2 fields |
| `apps/web/lib/trading-engine/chart-entry-proposal.ts` | 7 | Add exitModel/invalidationLevel/triggerLevel |
| `apps/web/lib/trading-engine/rejected-trigger-journal.ts` | 8 | NEW |
| `apps/web/lib/trading-engine/journal.ts` | 8 | Add new event type |
| `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts` | 9 | Wire all gates |
| `apps/web/lib/trading-engine/strategy-versions.ts` | 9 | NEW |
| `apps/web/lib/trading-engine/walk-forward-replay.ts` | 10 | NEW |
| `apps/web/lib/trading-engine/backtest-cli.ts` | 10 | Add walk-forward command |
| `apps/web/lib/trading-engine/forward-performance.ts` | 10,11 | Add per-strategy attribution |
| `apps/web/lib/trading-engine/daily-engine-report.ts` | 11 | Add §27.3 + §31 metrics |

## Appendix B — Test inventory (file → purpose)

| Test file | Phase | Test count (approx) |
|---|---|---:|
| `trading-profile-v2.test.ts` | 1 | 8 |
| `momentum-score.test.ts` | 2 | 25+ |
| `market-regime.test.ts` | 3 | 15 |
| `bar-state-machine.test.ts` | 4 | 25 |
| `gap-classifier.test.ts` | 5 | 8 |
| `corp-action-gate.test.ts` | 5 | 5 |
| `consecutive-loss-monitor.test.ts` | 6 | 8 |
| `trade-planning-v2.test.ts` | 7 | 8 |
| `rejected-trigger-journal.test.ts` | 8 | 6 |
| `autonomous-chart-signal-runner-v2.test.ts` | 9 | 10 |
| `walk-forward-replay.test.ts` | 10 | 8 |
| `daily-engine-report-v2.test.ts` | 11 | 6 |
| **Total** | | **~132** |

## Appendix C — Open review items from v2

These items from my v2 review remain open and need to be addressed:

| Item | Resolution |
|---|---|
| A: Bar 1 failure rule consistency | Will be addressed in Phase 0 with explicit clarification in the strategy doc |
| B: Setup B "validated breakout level" definition | Phase 0 spike |
| C: VWAP Reclaim depth | Phase 0 spike |
| D: Setup D "established intraday uptrend" | Phase 0 spike |
| E: Setup E compression definition | Phase 0 spike |
| F: §20 "structural low" | Phase 0 spike |
| G: §20 "irrational" clause replacement | Phase 0 spike |
| H: Regime classifier edge cases | Phase 0 spike |
| I: Rejected-trigger outcome tracking | Phase 8 |
| J: Trade-journal entry-expiry and order-type fields | Phase 7 |
| K: Cost-modeling partial fills | Phase 10 |
| L: Out-of-sample definition | Phase 10 |
| M: Strategy version identifier | Phase 9 |
| N: Setup precedence data-driven | Document-only — strategy doc §24 already covers it |
| P: Max position cap rationale | Phase 1 (add to profile schema comment) |
| Q: Trigger-time semantics | Phase 0 spike |
| R: System integration docs | Phase 9 (architecture doc) |

---

**End of plan.**