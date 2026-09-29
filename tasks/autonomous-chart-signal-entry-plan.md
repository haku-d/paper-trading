# Implementation Plan: Autonomous Entry from 2m Chart Candidate Signals

## Overview

Build a direct autonomous paper-entry path driven by chart candidate signals from `apps/web/lib/trading-engine/trade-candidate-markers.ts`, using a 2-minute decision chart. This path should not use `runShadowAnalysisForSymbol` / rules analysis to decide autonomous entries. The watchlist still defines the symbol universe, but autonomous entry decisions come from a lean chart-signal pipeline:

```text
Watchlist symbol
  → 2m bars + quote + daily bars
  → chart candidate signal detection
  → signal sequence state / duplicate handling
  → direct chart-signal quality gate
  → existing risk evaluation
  → existing deterministic trade planning
  → existing paper order creation
```

The key behavior change is:

> Rules/shadow analysis is optional for user-facing analysis, but autonomous entry should be triggered only by fresh 2m chart signals and managed as a signal sequence so repeated entry markers before an exit do not create duplicate trades.

## Current Codebase Context

### Existing watchlist/autonomous path

```mermaid
flowchart TD
    A[watchlist-scanner tick] --> B[getCurrentUserWatchlistSymbols]
    B --> C[runShadowAnalysisForSymbol]
    C --> D[fetch quote, 5m bars, daily bars, news]
    D --> E[generateRulesBasedStockAnalysisWithEvidence]
    E --> F[persistTradingEngineAnalysis]
    F --> G{autonomousPaperEngine enabled?}
    G -->|yes| H{bullish + quality/early-entry eligible?}
    H -->|yes| I[executeAutonomousPaperEntryFromAnalysis]
    I --> J[risk + plan + paper order]
```

Relevant files:

- `apps/web/worker/watchlist-scanner.ts`
  - Currently loops watchlist symbols and calls `runShadowAnalysisForSymbol({ autonomousPaperEngine })`.
- `apps/web/lib/trading-engine/shadow-analysis.ts`
  - Heavy analysis pipeline: quote, bars, news, mandate bars, rules analysis, persistence, autonomous handoff.
- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`
  - Existing durable risk/planning/order lifecycle.
- `apps/web/lib/trading-engine/trade-candidate-markers.ts`
  - Existing chart signal detector.
- `apps/web/lib/validations/analysis.ts`
  - `AnalysisIntervalSchema` already includes `"2m"`.
- `apps/web/lib/market-data/bar-aggregator.ts`
  - `getIntervalSeconds("2m")` is already supported.

### New autonomous path

```mermaid
flowchart TD
    A[watchlist-scanner tick] --> B[getCurrentUserWatchlistSymbols]
    B --> C{autonomousPaperEngine?}
    C -->|no| D[optional shadow analysis / current behavior]
    C -->|yes| E[runAutonomousChartSignalTick]
    E --> F[fetch quote + 2m bars + daily bars]
    F --> G[completed 2m bars]
    G --> H[detectTradeCandidateSignals]
    H --> I[select sequence-aware entry signal]
    I --> J{action?}
    J -->|ENTER| K[executeAutonomousPaperEntryFromChartSignal]
    J -->|IGNORE/UPDATE_SEQUENCE| L[persist/log signal state only]
    J -->|EXIT_INDICATED| M[future exit-management handoff]
    K --> N[existing risk evaluation]
    N --> O[existing deterministic plan]
    O --> P[paper entry order]
```

## Target Behavior

1. The scanner evaluates only symbols in the user watchlist.
2. When `autonomousPaperEngine` is enabled, the scanner should use the direct 2m chart-signal path for autonomous entry instead of rules/shadow analysis.
3. The direct path should fetch only the data needed for autonomous entry:
   - quote
   - 2m intraday bars
   - daily bars for liquidity / ADV checks
   - no news and no rules-analysis mandate bars unless separately required by risk/eligibility code
4. Entry can proceed only from a selected `TradeCandidateSignal` where:
   - `direction === "in"`
   - strength is `"confirmed"` or `"strong"` by default
   - signal is on the latest completed 2m bar by default
   - signal is not vetoed by same-bar or more recent `direction: "out"` evidence
   - signal maps to a supported long-entry setup contract
5. Repeated `in` signals before an exit should not create repeated entries by default.
6. Existing durable safety remains:
   - market session open
   - no new entries after the entry cutoff
   - held positions must be exited 30 minutes before market close
   - account balance/equity daily loss around 2% stops the trading engine for the account
   - account exists and supported
   - risk permissions and kill switches
   - position/active-plan/duplicate protection
   - risk evaluation
   - risk reservation
   - deterministic trade planning
   - idempotent paper order creation
7. Rules/shadow analysis can still exist for dashboard/manual analysis, but it is not the autonomous entry trigger.

## Architecture Decisions

### Decision 1: Add a direct autonomous chart-signal runner

Create a new module, likely:

- `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts`

Responsibilities:

- fetch quote, 2m bars, and daily bars for one symbol/account
- trim to completed 2m bars
- call `detectTradeCandidateSignals`
- call sequence-aware selector
- call chart-signal autonomous entry execution when action is `ENTER`
- return a structured outcome for scanner logging

This keeps `watchlist-scanner.ts` as orchestration and avoids putting market-data or state-machine logic in the worker file.

### Decision 2: Keep shadow analysis separate from autonomous entry

`runShadowAnalysisForSymbol` should no longer be required for autonomous entry. There are two viable modes:

- **Autonomous mode:** `watchlist-scanner` calls direct chart-signal runner.
- **Analysis-only mode:** `watchlist-scanner` may continue calling shadow analysis when autonomous is disabled, if that behavior is still useful for persisted analyses.

Recommended first release:

```ts
if (options.autonomousPaperEngine) {
  await runAutonomousChartSignalForSymbol(...);
} else {
  await runShadowAnalysisForSymbol(...);
}
```

This preserves existing non-autonomous scanner behavior while making autonomous entry independent from rules analysis.

### Decision 3: Use 2m completed bars for autonomous entry

Introduce constants:

```ts
const AUTONOMOUS_ENTRY_INTERVAL = "2m";
const AUTONOMOUS_ENTRY_RANGE = "1d"; // or "5d" if provider needs more lookback
const AUTONOMOUS_ENTRY_INTERVAL_MS = 2 * 60 * 1000;
```

Use completed bars only:

- During open sessions, exclude the active 2m candle.
- Outside open sessions, autonomous runner should not enter and can skip before fetching or after session check.
- Do not open new entries once the entry window is closed or if there is not enough time to manage the trade before the forced exit cutoff.

Rationale:

- 2m is faster than 5m and better matches chart-marker responsiveness.
- Completed bars avoid acting on mid-candle flicker.

Implementation note:

- `2m` is already present in `AnalysisIntervalSchema` and `BarAggregator`.
- Validate Yahoo/provider support for `getBars(symbol, "2m", range)` with the intended range. If `1d` is too short for detector lookback/volume baselines, use `5d` and trim to current session for entry recency.

### Decision 4: Enforce 30-minute-before-close position exit

Held autonomous positions should be flat 30 minutes before the market closes.

Existing code already has a market-session `forcedExitAt` concept in `xtse-calendar.ts`, but current tests indicate it is set to 10 minutes before close (`15:50` on regular days and `12:50` on early-close days). Update the calendar and all consumers so `forcedExitAt = closeAt - 30 minutes`:

- regular XTSE day: close `16:00 America/Toronto`, forced exit `15:30`
- early close day: close `13:00 America/Toronto`, forced exit `12:30`

Autonomous entry should also fail closed at/after this cutoff. Prefer no new entries when `asOf >= session.entryCloseAt` or `asOf >= session.forcedExitAt`; if both exist, use the stricter earlier cutoff. Trade plans should continue to use `session.forcedExitAt` as `timeExitAt`, so existing order/exit management closes positions before the cutoff.

### Decision 5: Add a sequence-aware signal state machine

Repeated entry signals in a row are expected. Treat them as a sequence, not separate trade attempts.

Recommended states per `{accountId, symbol, strategyVersionId}`:

```text
FLAT
  first actionable IN signal → ENTER_REQUESTED / ENTRY_PENDING
ENTRY_PENDING
  repeated IN signal → IGNORE_DUPLICATE or UPDATE_SEQUENCE
  OUT signal → CANCEL_OR_MARK_EXIT_INDICATED (future behavior)
IN_POSITION
  repeated IN signal → IGNORE_PYRAMIDING_DISABLED or UPDATE_SEQUENCE
  OUT signal → EXIT_INDICATED (future exit handoff)
COOLDOWN
  IN signal → IGNORE_COOLDOWN
  cooldown expires → FLAT
```

First release policy:

- No pyramiding / scaling in by default.
- First valid `in` signal can create one entry attempt.
- Subsequent `in` signals before an exit are logged/persisted as sequence confirmations but do not create new entries.
- If there is an active entry order, active plan, open trade, or open position, repeated `in` signals are ignored for entry.
- A valid `out` signal marks the sequence as exit-indicated and suppresses new entries until current trade is closed or cooldown clears.

### Decision 6: Start with DB-derived sequence state; add explicit state persistence if needed

For the first implementation, derive most state from existing durable records:

- active entry order / active plan → `ENTRY_PENDING`
- open position / open trade episode → `IN_POSITION`
- recent setup signal/trade journal/cooldown → `COOLDOWN` or duplicate suppression
- no active state → `FLAT`

Add a lightweight explicit sequence record only if existing records are insufficient to answer:

- last selected chart marker
- last `out` signal time
- repeated `in` count before exit
- sequence ID for audit/review

Possible model later:

```text
AutonomousSignalSequence
  accountId
  symbol
  strategyVersionId
  state
  firstEntrySignalAt
  latestEntrySignalAt
  latestExitSignalAt
  entrySignalCount
  lastMarkerId
  lastMarkerStrength
  lastMarkerConfidence
  activeTradeId / activePlanId
```

Recommended first release: avoid schema migration unless sequence audit is required immediately. Use existing hard gates plus structured logs. Add a task to persist explicit sequence state if logs are not enough.

### Decision 7: Create a chart-signal adapter and direct execution entrypoint

Create a pure adapter module, likely:

- `apps/web/lib/trading-engine/chart-signal-entry.ts`

Responsibilities:

- select the entry candidate from raw `TradeCandidateSignal[]`
- classify repeated/sequence signals
- map marker IDs to setup contracts
- derive entry/stop/target from signal evidence, 2m bars, quote, and profile
- build evidence compatible with existing setup signal/journal contracts

Add or refactor autonomous engine function:

```ts
executeAutonomousPaperEntryFromChartSignal(...)
```

This should reuse the existing risk/planning/order lifecycle from `autonomous-paper-engine.ts` but not depend on `RulesBasedDecisionEvidence` or `SetupSignal` from rules analysis.

### Decision 8: Enforce account-level daily loss kill switch around 2%

The engine should monitor account equity/balance during the trading day and stop autonomous trading when daily loss reaches the configured limit, targeted at about 2% of day-start equity.

Existing code already has useful pieces:

- `TradingProfileSnapshot.risk.maxDailyLossPct` exists, but the current default is `1`.
- `evaluateRiskDecision` rejects new entries when `portfolio.dayRealizedPnl` breaches `maxDailyLossPct`.
- `equity-snapshotter.ts` records equity/cash/market value during market hours.
- `engineKillSwitch` and `getEngineExecutionPermissions` can pause account entries while preserving exit/cancel/protection permissions.

For this feature, daily loss monitoring should be stronger than per-entry rejection:

- compute day-start equity from the first session snapshot, account initial/cash state, or a persisted daily baseline
- compute current equity from cash plus marked-to-market positions
- if `(dayStartEquity - currentEquity) / dayStartEquity >= maxDailyLossPct`, activate an account-scoped kill switch
- target default should be 2% unless a profile/account setting overrides it
- once tripped, entries stop immediately, but exits/protective order management remain allowed
- the halt should be auditable with reason code such as `ENGINE_DAILY_LOSS_LIMIT_EXCEEDED` and metadata including baseline equity, current equity, loss amount, and loss percent

This should run in two places:

1. As a scheduled/account maintenance task, so the engine halts even if no new entry is attempted.
2. Inside the direct chart-signal runner before entry execution, so a stale scheduled check cannot allow one more entry after the limit is breached.

### Decision 9: Preview and reserve balance per signal in multi-symbol watchlists

When the watchlist has more than one symbol, multiple symbols can emit entry signals in the same scanner tick. The engine must calculate and expose the exact proposed order allocation before submitting each order.

Current risk sizing already follows this model:

```text
riskBudget = accountEquity * riskPerTradePct
riskPerShare = entryPrice - stopPrice
rawQty = floor(riskBudget / riskPerShare)
approvedQty = min(rawQty, cash cap, gross exposure cap, symbol exposure cap, sector cap, liquidity cap)
buyingPowerRequired = approvedQty * entryPrice
riskAmount = approvedQty * riskPerShare
```

With current default profile values:

- `riskPerTradePct = 0.25%`
- `maxOpenRiskPct = 1%`
- `maxPositions = 3`
- `maxSymbolExposurePct = 25%`
- `maxGrossExposurePct = 75%`
- `maxLiquidityParticipationPct = 2%`

So the engine does **not** put the whole account balance into each order. It sizes by risk first, then caps by available cash/exposure/liquidity. The actual cash/balance reserved for the order is `buyingPowerRequired`, which is persisted as `riskReservation.cashAmount`.

For multi-symbol simultaneous signals, the direct runner should:

1. Rank actionable signals deterministically by strength, confidence, marker priority, and optionally symbol order.
2. Before each order, recompute account cash/exposure/open-risk state including active reservations already created earlier in the same tick.
3. Produce an allocation preview:
   - symbol
   - entry price
   - stop price
   - target price
   - approved quantity
   - risk amount
   - buying power / cash to reserve
   - percent of equity
   - rejection/cap reason if reduced or rejected
4. Submit the order only if the preview passes risk/planning.
5. Log and/or persist the preview so the operator can see how much balance was allocated for each signal.

### Decision 10: Direct chart-signal quality replaces rules quality for autonomous entry

Since shadow/rules analysis is skipped, autonomous entry needs a lean chart-signal quality gate.

Initial chart quality inputs:

- marker strength/confidence
- latest completed 2m bar freshness
- quote freshness/price validity
- 2m data sufficiency
- daily ADV/liquidity
- spread if available from quote
- entry/stop/target validity
- reward/risk threshold
- duplicate/open-position/active-plan state

This gate should produce an auditable quality result independent of `RulesBasedDecisionEvidence`.

Suggested new output:

```ts
type ChartSignalQualityDecision = {
  passed: boolean;
  rejectedReasons: string[];
  score: number;
  factors: Array<{ name: string; score: number; max: number; reasons: string[] }>;
};
```

This can feed existing risk input `candidate.qualityPassed` and `candidate.score` without pretending rules analysis passed.

## Signal Sequence Policy

### Conservative first-release behavior

| Situation | Action |
|---|---|
| No signal | Skip: `NO_CHART_SIGNAL` |
| Latest signal is `watch` | Skip: `WATCH_ONLY` |
| Latest signal is `out` | Mark/log exit indicated; no new entry |
| Fresh first `in` signal while flat | Attempt one autonomous entry |
| Repeated `in` while entry order active | Do not create a second entry; log `ENTRY_ALREADY_PENDING` |
| Repeated `in` while position/trade open | Do not pyramid; log `PYRAMIDING_DISABLED` |
| Repeated `in` after a recent rejected entry | Respect cooldown/idempotency; log rejection or cooldown reason |
| Same-bar `in` and `out` signals | Fail closed; skip entry unless a future explicit priority rule is added |
| More recent `out` than `in` | Suppress entry until a newer valid `in` appears |

### Future extension options

- Use repeated `strong` `in` signals to tighten stop or raise conviction, but not increase quantity.
- Enable profile-controlled pyramiding later, with separate risk caps and explicit acceptance criteria.
- Connect `out` signals to autonomous exit management.

## Marker Mapping

Initial long-entry mapping:

| Marker ID | Direction required | Minimum strength | Setup contract | Sequence role |
|---|---:|---:|---|---|
| `momentum_breakout` | `in` | `confirmed` | `BREAKOUT` | Entry trigger |
| `breakout_candidate` | `in` | `confirmed` | `BREAKOUT` | Entry trigger |
| `range_expansion` | `in` | `confirmed` | `RANGE_BREAK` | Entry trigger |
| `vwap_reclaim` | `in` | `confirmed` | `VWAP_RECLAIM` | Entry trigger |
| `sma_reclaim` | `in` | `confirmed` | `TREND_PULLBACK` | Entry trigger |
| `candle_pattern_entry` | `in` | `confirmed` | `BREAKOUT_RETEST` fallback | Entry trigger if mapped safely |
| `volume_expansion` | `in` | `strong` | confirmatory or `BREAKOUT` fallback | Prefer confirmation, not standalone |
| `candle_pattern_exit` | `out` | any | none | Entry veto / future exit |

Open decision: standalone `volume_expansion` should be disabled by default unless paired with another same-bar `in` signal.

## Entry/Stop/Target Derivation on 2m Chart

### Entry price

Priority:

1. Current quote price if valid and not above planned limit tolerance.
2. Latest completed 2m bar close.
3. Marker evidence close, if valid.

### Stop price

Priority:

1. Marker-specific structural level:
   - breakout/range: below compressed low, prior range low, or recent swing low
   - VWAP reclaim: below VWAP or signal candle low
   - SMA reclaim: below SMA or signal candle low
2. Recent 2m swing low.
3. Volatility fallback, e.g. `entry - max(recentAverageRange * N, minimum cents)`.

### Target price

Priority:

1. `entry + (entry - stop) * profile.quality.minRewardRisk`.
2. Conservative default 2R if profile unavailable.

All derived values must still pass `buildDeterministicTradePlan` validations.

## Task List

### Phase 1: Direct 2m chart-signal foundation

#### Task 1: Add 2m autonomous chart data loader

**Description:** Add a small service/helper that fetches quote, 2m bars, and daily bars for one symbol and returns completed 2m decision bars.

**Acceptance criteria:**

- [ ] Fetches `marketDataService.getQuote(symbol)`.
- [ ] Fetches `marketDataService.getBars(symbol, "2m", range)`.
- [ ] Fetches daily bars for ADV/liquidity.
- [ ] Filters out incomplete active 2m candle during open sessions.
- [ ] Returns typed skip reason for insufficient bars/provider failure.
- [ ] Does not fetch news or call rules analysis.

**Verification:**

- [ ] Unit tests prove active 2m candle exclusion.
- [ ] Unit tests prove provider failure returns a safe skip outcome.

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts`
- `apps/web/lib/trading-engine/__tests__/autonomous-chart-signal-runner.test.ts`

**Estimated scope:** Medium

#### Task 2: Build chart-signal selector for latest completed 2m bar

**Description:** Add a pure selector that chooses an actionable entry signal from `detectTradeCandidateSignals` output.

**Acceptance criteria:**

- [ ] Requires `direction: "in"`.
- [ ] Requires `confirmed` or `strong` by default.
- [ ] Requires latest completed 2m bar by default.
- [ ] Fails closed on same-bar `out` veto by default.
- [ ] Suppresses entry when a more recent `out` signal exists.
- [ ] Tie-breaks deterministically by strength, confidence, and marker priority.
- [ ] Returns typed skip reasons.

**Verification:**

- [ ] Unit tests cover no signal, watch-only, out-only, stale, same-bar conflict, and valid entry.

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/trading-engine/chart-signal-entry.ts`
- `apps/web/lib/trading-engine/__tests__/chart-signal-entry.test.ts`

**Estimated scope:** Medium

#### Task 3: Add sequence-state classifier for repeated entry signals

**Description:** Determine whether a selected `in` signal should create a new entry, update/log an existing signal sequence, or be ignored because entry/position already exists.

**Acceptance criteria:**

- [ ] Detects active entry order/plan as `ENTRY_PENDING`.
- [ ] Detects open position/trade as `IN_POSITION`.
- [ ] Rejects repeated `in` signals while pending/position is active.
- [ ] Suppresses entry after valid `out` signal until a newer valid `in` signal appears.
- [ ] Produces explicit sequence outcomes: `ENTER`, `ENTRY_ALREADY_PENDING`, `PYRAMIDING_DISABLED`, `EXIT_INDICATED`, `COOLDOWN`, `IGNORE_DUPLICATE`.

**Verification:**

- [ ] Unit tests cover repeated `in` signals before exit.
- [ ] Unit tests cover `out` then newer `in` resets eligibility.

**Dependencies:** Task 2

**Files likely touched:**

- `apps/web/lib/trading-engine/chart-signal-entry.ts`
- `apps/web/lib/trading-engine/__tests__/chart-signal-entry.test.ts`
- Possibly existing persistence/query helpers for active plan/order/trade state

**Estimated scope:** Medium

### Checkpoint A: Direct signal foundation

- [ ] 2m data loading is covered.
- [ ] Chart signal selection is deterministic.
- [ ] Repeated entry signals are classified safely.
- [ ] No order/risk execution code has changed yet.

### Phase 2: Direct chart-signal quality and execution adapter

#### Task 4: Add direct chart-signal quality gate

**Description:** Add a rules-analysis-free quality decision for chart entries using marker confidence, data quality, liquidity, spread, entry/stop/target validity, and sequence state.

**Acceptance criteria:**

- [ ] Produces `passed`, `rejectedReasons`, `score`, and score factors.
- [ ] Fails closed on stale/missing quote, insufficient bars, invalid price, invalid stop/target, or below-threshold signal.
- [ ] Does not depend on `RulesBasedDecisionEvidence`.
- [ ] Emits auditable reason codes.

**Verification:**

- [ ] Unit tests cover pass and each major rejection reason.

**Dependencies:** Tasks 1–3

**Files likely touched:**

- `apps/web/lib/trading-engine/chart-signal-entry.ts`
- `apps/web/lib/trading-engine/__tests__/chart-signal-entry.test.ts`
- Possibly `apps/web/lib/trading-engine/pipeline-contracts.ts` for reason codes

**Estimated scope:** Medium

#### Task 5: Change forced exit cutoff to 30 minutes before market close

**Description:** Update market-session cutoff calculation so held positions are planned/managed to exit 30 minutes before the session close, including early-close days.

**Acceptance criteria:**

- [ ] `getXtseSession` returns `forcedExitAt = closeAt - 30 minutes`.
- [ ] Regular XTSE sessions force exit at `15:30 America/Toronto`.
- [ ] Early-close sessions force exit at `12:30 America/Toronto`.
- [ ] `buildDeterministicTradePlan` continues using `session.forcedExitAt` as `timeExitAt`.
- [ ] Autonomous chart-signal entry rejects entries at/after the forced exit cutoff.
- [ ] Existing day-replay/end-of-day tests are updated from the old 10-minute cutoff to the 30-minute cutoff.

**Verification:**

- [ ] `pnpm --filter web test lib/trading-engine/__tests__/xtse-calendar.test.ts`
- [ ] `pnpm --filter web test lib/trading-engine/__tests__/day-replay.test.ts`
- [ ] Trade-planning/autonomous chart-signal tests assert no entry at/after cutoff.

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/trading-engine/xtse-calendar.ts`
- `apps/web/lib/trading-engine/__tests__/xtse-calendar.test.ts`
- `apps/web/lib/trading-engine/__tests__/day-replay.test.ts`
- `apps/web/lib/trading-engine/trade-planning.ts` if additional guard behavior is needed
- `apps/web/lib/trading-engine/chart-signal-entry.ts` or runner quality gate

**Estimated scope:** Small/Medium

#### Task 6: Add account daily-loss monitor and engine kill switch

**Description:** Monitor account equity/balance during the trading day and pause account entries when daily loss reaches the configured threshold, targeted at 2% of day-start equity.

**Acceptance criteria:**

- [ ] Determine a day-start equity baseline per account/session.
- [ ] Compute current equity from cash plus marked-to-market positions.
- [ ] Default daily loss halt threshold is about 2% unless profile/account config overrides it.
- [ ] When current daily loss percent exceeds the threshold, activate an account-scoped engine kill switch.
- [ ] Kill switch reason code is explicit, e.g. `ENGINE_DAILY_LOSS_LIMIT_EXCEEDED`.
- [ ] Kill switch metadata includes baseline equity, current equity, loss amount, loss percent, threshold percent, and timestamp.
- [ ] Entries are blocked immediately through `getEngineExecutionPermissions`.
- [ ] Entry cancellation, protective exits, forced exits, and risk release remain allowed.
- [ ] Direct chart-signal runner checks this guard before attempting entry execution.
- [ ] Scheduled/account maintenance checks this guard even when no new entry signal occurs.

**Verification:**

- [ ] Unit tests cover below-threshold, exactly-at-threshold, and above-threshold behavior.
- [ ] Tests assert the kill switch is created once/idempotently for the account/day.
- [ ] Tests assert entries are blocked while exit/protection permissions remain allowed.
- [ ] Dashboard/status tests expose daily loss halt reason.

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/trading-engine/daily-loss-monitor.ts` or similar new module
- `apps/web/lib/trading/equity-snapshotter.ts`
- `apps/web/lib/trading-engine/risk-reservations.ts`
- `apps/web/lib/trading-engine/dashboard.ts`
- `apps/web/lib/trading-engine/trading-profile.ts`
- scheduler task registry/account tasks if adding a recurring monitor tick
- tests for risk reservations, dashboard/status, and the new monitor

**Estimated scope:** Medium/Large

#### Task 7: Add multi-symbol allocation preview before order submission

**Description:** For each actionable entry signal, calculate and expose how much account balance/cash will be reserved before submitting the paper order, especially when multiple watchlist symbols signal in the same tick.

**Acceptance criteria:**

- [ ] Allocation preview includes symbol, entry, stop, target, approved quantity, risk amount, buying power required, percent of equity, and cap/rejection reasons.
- [ ] Preview uses the same risk sizing formula as `evaluateRiskDecision`.
- [ ] Multi-symbol signals are processed in deterministic priority order.
- [ ] Account cash, gross exposure, open risk, symbol exposure, and active reservations are recomputed before each order attempt.
- [ ] A reservation/order created for the first symbol reduces available allocation for later symbols in the same tick.
- [ ] If an order would exceed cash/open-risk/exposure limits, the preview shows the reason and no order is submitted.
- [ ] Preview is logged and included in the runner outcome for UI/status consumption.

**Verification:**

- [ ] Unit tests cover two simultaneous signals where both fit risk limits.
- [ ] Unit tests cover two simultaneous signals where the first consumes enough risk/cash to reject or reduce the second.
- [ ] Tests assert `buyingPowerRequired` equals the cash amount reserved in `riskReservation.cashAmount`.

**Dependencies:** Tasks 4, 6

**Files likely touched:**

- `apps/web/lib/trading-engine/chart-signal-entry.ts`
- `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts`
- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`
- tests for chart-signal runner and autonomous paper engine

**Estimated scope:** Medium

#### Task 8: Extract reusable autonomous paper entry builder

**Description:** Refactor `autonomous-paper-engine.ts` so risk/planning/order creation can be used without rules-analysis evidence.

**Acceptance criteria:**

- [ ] Existing `executeAutonomousPaperEntryFromAnalysis` tests still pass unchanged.
- [ ] Shared code can accept direct chart-signal setup/evidence/score inputs.
- [ ] Existing idempotency and order behavior remain unchanged.

**Verification:**

- [ ] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
- [ ] Type-check passes.

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`
- `apps/web/lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`

**Estimated scope:** Medium/Large; split if necessary.

#### Task 9: Add `executeAutonomousPaperEntryFromChartSignal`

**Description:** Add a direct execution entrypoint that takes the selected 2m chart signal, quality decision, quote, bars, daily bars, and profile/account context, then reuses existing risk/planning/order lifecycle.

**Acceptance criteria:**

- [ ] Does not require `RulesBasedDecisionEvidence`.
- [ ] Persists setup signal using chart marker evidence.
- [ ] Uses marker bar time for signal idempotency where practical.
- [ ] Uses chart-signal quality score for risk candidate score.
- [ ] Rejects invalid/unsupported signals without creating risk/order records.
- [ ] Still runs risk evaluation and planning before order creation.

**Verification:**

- [ ] Tests prove a valid 2m `momentum_breakout` can create one paper entry.
- [ ] Tests prove repeated `in` while active/pending does not create another order.
- [ ] Tests prove `out`/watch/stale signals do not create orders.

**Dependencies:** Tasks 2–8

**Files likely touched:**

- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`
- `apps/web/lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
- `apps/web/lib/trading-engine/chart-signal-entry.ts`

**Estimated scope:** Medium/Large

### Checkpoint B: Direct execution adapter ready

- [ ] Valid chart signals can flow through risk/planning in tests.
- [ ] Invalid/repeated signals fail closed.
- [ ] Existing rules-analysis autonomous tests still pass if legacy function remains.

### Phase 3: Worker integration

#### Task 10: Add `runAutonomousChartSignalForSymbol`

**Description:** Implement the per-symbol autonomous runner that combines data loading, detection, selection, sequence classification, quality gate, and execution.

**Acceptance criteria:**

- [ ] Returns structured outcomes such as `ENTRY_CREATED`, `NO_SIGNAL`, `SEQUENCE_IGNORED`, `QUALITY_REJECTED`, `RISK_REJECTED`, `PLANNING_REJECTED`, `BLOCKED`, `ERROR`.
- [ ] Never calls `runShadowAnalysisForSymbol`.
- [ ] Does not fetch news.
- [ ] Logs symbol, marker ID, strength, confidence, sequence outcome, and lifecycle outcome.

**Verification:**

- [ ] Runner tests mock market data and execution entrypoint.
- [ ] Tests prove repeated `in` signals before exit do not execute twice.

**Dependencies:** Tasks 1–9

**Files likely touched:**

- `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts`
- `apps/web/lib/trading-engine/__tests__/autonomous-chart-signal-runner.test.ts`

**Estimated scope:** Medium

#### Task 11: Route autonomous scanner ticks to direct chart-signal runner

**Description:** Update `watchlist-scanner.ts` so `autonomousPaperEngine: true` uses the direct runner; non-autonomous mode can keep existing shadow-analysis behavior if desired.

**Acceptance criteria:**

- [ ] Autonomous mode does not call `runShadowAnalysisForSymbol`.
- [ ] Autonomous mode calls `runAutonomousChartSignalForSymbol` for each watchlist symbol.
- [ ] Non-autonomous mode behavior is explicitly preserved or removed by decision.
- [ ] Scanner status/logs remain understandable.

**Verification:**

- [ ] `worker/__tests__/watchlist-scanner.test.ts` asserts autonomous mode uses direct runner.
- [ ] Existing scanner tests updated for the new branch.

**Dependencies:** Task 10

**Files likely touched:**

- `apps/web/worker/watchlist-scanner.ts`
- `apps/web/worker/__tests__/watchlist-scanner.test.ts`

**Estimated scope:** Small/Medium

### Checkpoint C: Autonomous entry skips shadow analysis

- [ ] Autonomous scanner path does not run rules/shadow analysis.
- [ ] Watchlist symbols still iterate correctly.
- [ ] Repeated entry signals before exit are handled safely.
- [ ] Focused tests pass.

### Phase 4: Sequence persistence, observability, and operations

#### Task 12: Persist or journal chart-signal sequence events

**Description:** Decide whether structured logs are enough for first release or add durable sequence records/journal entries.

**Acceptance criteria:**

- [ ] At minimum, every selected signal and repeated-signal outcome is observable.
- [ ] Entry sequence can be reconstructed for a symbol/trade from records/logs.
- [ ] If adding a DB model, migration and indexes are included.

**Verification:**

- [ ] Tests or migration checks cover persistence if added.

**Dependencies:** Task 10

**Files likely touched:**

- `apps/web/lib/trading-engine/journal.ts`
- `apps/web/prisma/schema.prisma` if explicit model is added
- Tests for chosen persistence path

**Estimated scope:** Small if logs only; Medium/Large if schema is added.

#### Task 13: Connect `out` signals to exit-management planning

**Description:** For first release, `out` signals should suppress new entries and log exit indication. Later, connect them to autonomous exit management.

**Acceptance criteria for first release:**

- [ ] `out` signals never create entries.
- [ ] `out` signals suppress repeated entries until a newer valid `in` signal or closed/cooldown state.
- [ ] `out` signals are logged with marker ID and confidence.

**Future acceptance criteria:**

- [ ] `out` signals can request exit/stop tightening through autonomous exit manager.

**Dependencies:** Tasks 3, 10

**Files likely touched:**

- `apps/web/lib/trading-engine/chart-signal-entry.ts`
- `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts`

**Estimated scope:** Small for first release.

#### Task 14: Update runbook for direct 2m chart-signal autonomous mode

**Description:** Document how to run, observe, validate, and roll back the new autonomous mode.

**Acceptance criteria:**

- [ ] Documents that autonomous entry skips rules/shadow analysis.
- [ ] Documents 2m interval behavior and completed-candle policy.
- [ ] Documents repeated-entry-signal handling.
- [ ] Documents expected outcome/skip reason codes.
- [ ] Documents rollback by disabling `TRADING_ENGINE_AUTONOMOUS_PAPER` or account execution tasks.

**Verification:**

- [ ] Human review.

**Dependencies:** Task 9

**Files likely touched:**

- `tasks/autonomous-chart-signal-entry-runbook.md` or `tasks/shadow-forward-runbook.md`

**Estimated scope:** Small

### Checkpoint D: Ready for paper forward test

- [ ] Autonomous mode bypasses shadow/rules analysis for entry.
- [ ] Direct 2m chart signals are the only autonomous entry trigger.
- [ ] Repeated `in` signals do not create duplicate entries before exit.
- [ ] `out` signals suppress entries and are observable.
- [ ] Held positions exit 30 minutes before market close.
- [ ] No new autonomous entries are opened at/after the forced exit cutoff.
- [ ] Account daily loss around 2% activates the engine kill switch and blocks new entries.
- [ ] Exits/protective order management remain allowed after a daily-loss halt.
- [ ] `pnpm --filter web test` passes or unrelated failures are documented.
- [ ] `pnpm --filter web type-check` passes.
- [ ] Human approves paper-only forward run.

## Testing Strategy

### Unit tests

- 2m data loader:
  - excludes active 2m candle
  - returns insufficient data skip
  - handles provider error fail-closed

- Chart selector:
  - no signals
  - watch-only signals
  - out-only signals
  - latest valid in signal
  - stale in signal
  - same-bar in/out conflict
  - newer out suppresses older in
  - marker priority tie-break

- Sequence classifier:
  - flat + first in ⇒ enter
  - pending + repeated in ⇒ no second entry
  - in-position + repeated in ⇒ pyramiding disabled
  - out indicated ⇒ suppress entry
  - newer in after out ⇒ eligible again

- Direct chart quality:
  - valid setup passes
  - low confidence fails
  - invalid stop/target fails
  - stale quote fails
  - insufficient liquidity fails
  - entry at/after forced exit cutoff fails
  - entry after daily-loss halt fails

- Autonomous engine:
  - valid chart signal creates risk/plan/order
  - repeated signal does not duplicate order
  - out/watch/stale signals do not create records
  - planned `timeExitAt` is 30 minutes before close
  - active daily-loss kill switch blocks entries while preserving exit permissions

### Focused commands

```sh
pnpm --filter web test lib/trading-engine/__tests__/chart-signal-entry.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-chart-signal-runner.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts
pnpm --filter web test worker/__tests__/watchlist-scanner.test.ts
pnpm --filter web type-check
```

### Full validation before paper forward run

```sh
pnpm --filter web test
pnpm --filter web type-check
```

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---:|---|
| 2m Yahoo/provider bars unavailable for chosen range | High | Validate `2m` provider support early; fallback to server-side aggregation from 1m or use supported range. |
| 2m signals are noisier than 5m | High | Require completed candles, confirmed/strong signals, quality score, and risk/planning gates. |
| Repeated entry markers duplicate orders | High | Sequence classifier + existing active order/position/plan gates + idempotency. |
| Out signal arrives before fill | Medium/High | First release logs/suppresses new entries; future task can cancel pending entry or tighten exit. |
| Skipping rules analysis removes mandate/data quality gates | High | Reintroduce lean direct checks: quote freshness, liquidity, spread, price range/profile mandate, duplicate/position state. |
| Entry/stop/target derived from 2m signal too tight | Medium | Enforce min stop cents, min reward cents, profile min reward/risk, planning validation. |
| Lack of durable sequence state hurts audit | Medium | Start with structured logs/journal; add explicit DB state if needed. |
| Live account impact | High | Keep account/mode/permission gates; paper-only until explicitly promoted. |

## Open Questions

1. Should autonomous direct path still run non-entry shadow analysis in parallel for observability, or skip it entirely when autonomous is enabled?
2. What range should be used for 2m bars: `1d` for minimal data, or `5d` for more stable detector baselines?
3. Should standalone `volume_expansion` ever trigger entry, or only confirm another same-bar `in` signal?
4. Should same-bar `out` always veto same-bar `in`, or should marker priority decide?
5. Should repeated `strong` `in` signals ever tighten stops or only log confirmation?
6. Do we need explicit DB persistence for signal sequences in v1, or are existing plan/order/trade records plus logs enough?
7. Should an `out` signal cancel a pending entry order in v1, or only suppress new entries?

## Recommended Implementation Order

1. Validate 2m market-data support and implement completed-bar loader.
2. Build pure selector and sequence classifier.
3. Build direct chart-signal quality gate.
4. Refactor autonomous engine to accept direct chart-signal inputs.
5. Implement per-symbol direct runner.
6. Route autonomous watchlist scanner ticks to the direct runner.
7. Add observability/runbook and decide whether sequence persistence is needed.
