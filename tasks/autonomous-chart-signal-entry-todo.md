# Todo: Autonomous Entry from 2m Chart Candidate Signals

> Source of truth: `tasks/autonomous-chart-signal-entry-plan.md`. Goal: autonomous paper entry bypasses shadow/rules analysis and uses fresh 2m chart candidate signals from `trade-candidate-markers.ts`, with sequence handling so repeated entry signals before exit do not duplicate trades.

## Phase 1 — Direct 2m chart-signal foundation

- [x] **Task 1: Add 2m autonomous chart data loader**
  - [x] Add helper/service, likely `apps/web/lib/trading-engine/autonomous-chart-signal-runner.ts`.
  - [x] Fetch quote via `marketDataService.getQuote(symbol)`.
  - [x] Fetch 2m bars via `marketDataService.getBars(symbol, "2m", range)`.
  - [x] Fetch daily bars for ADV/liquidity.
  - [x] Exclude incomplete active 2m candle during open sessions.
  - [x] Return safe typed skip outcomes for insufficient bars/provider failure.
  - [x] Do not fetch news.
  - [x] Do not call `runShadowAnalysisForSymbol` or rules analysis.
  - [x] Add tests for completed 2m candle filtering and provider failure.

- [x] **Task 2: Build chart-signal selector for latest completed 2m bar**
  - [x] Add pure selector module, likely `apps/web/lib/trading-engine/chart-signal-entry.ts`.
  - [x] Require `direction: "in"` for entry.
  - [x] Require `confirmed` or `strong` by default.
  - [x] Require latest completed 2m bar by default.
  - [x] Fail closed on same-bar `in`/`out` conflict by default.
  - [x] Suppress entry when a more recent `out` signal exists.
  - [x] Tie-break deterministically by strength, confidence, and marker priority.
  - [x] Return typed skip reasons.
  - [x] Add selector unit tests for no signal, watch-only, out-only, stale, conflict, and valid entry.

- [x] **Task 3: Add sequence-state classifier for repeated entry signals**
  - [x] Detect active entry order/plan as `ENTRY_PENDING`.
  - [x] Detect open position/trade as `IN_POSITION`.
  - [x] Repeated `in` while pending ⇒ no second entry; outcome `ENTRY_ALREADY_PENDING`.
  - [x] Repeated `in` while in position ⇒ no pyramiding; outcome `PYRAMIDING_DISABLED`.
  - [x] Valid `out` signal suppresses entries until newer valid `in` or cooldown clears.
  - [x] Emit sequence outcomes: `ENTER`, `ENTRY_ALREADY_PENDING`, `PYRAMIDING_DISABLED`, `EXIT_INDICATED`, `COOLDOWN`, `IGNORE_DUPLICATE`.
  - [x] Add tests for repeated `in` before exit and `out` then newer `in`.

### Checkpoint A — Direct signal foundation

- [x] 2m data loading is covered.
- [x] Chart signal selection is deterministic.
- [x] Repeated entry signals are classified safely.
- [x] No order/risk execution code has changed yet.

## Phase 2 — Direct chart-signal quality and execution adapter

- [x] **Task 4: Add direct chart-signal quality gate**
  - [x] Produce `passed`, `rejectedReasons`, `score`, and score factors.
  - [x] Fail closed on stale/missing quote.
  - [x] Fail closed on insufficient bars.
  - [x] Fail closed on invalid entry/stop/target.
  - [x] Fail closed on below-threshold marker strength/confidence.
  - [x] Include liquidity/spread/profile-mandate checks where available.
  - [x] Do not depend on `RulesBasedDecisionEvidence`.
  - [x] Add tests for pass and major rejection reasons.

- [x] **Task 5: Change forced exit cutoff to 30 minutes before market close**
  - [x] Update `getXtseSession` so `forcedExitAt = closeAt - 30 minutes`.
  - [x] Regular XTSE sessions force exit at `15:30 America/Toronto`.
  - [x] Early-close sessions force exit at `12:30 America/Toronto`.
  - [x] Ensure `buildDeterministicTradePlan` continues using `session.forcedExitAt` as `timeExitAt`.
  - [x] Ensure direct autonomous chart-signal entry rejects entries at/after the forced exit cutoff.
  - [x] Update old 10-minute cutoff tests in `xtse-calendar` and `day-replay`.
  - [x] Verify: `pnpm --filter web test lib/trading-engine/__tests__/xtse-calendar.test.ts`.
  - [x] Verify: `pnpm --filter web test lib/trading-engine/__tests__/day-replay.test.ts`.

- [x] **Task 6: Add account daily-loss monitor and engine kill switch**
  - [x] Determine day-start equity baseline per account/session.
  - [x] Compute current equity from cash plus marked-to-market positions.
  - [x] Default daily loss halt threshold to about 2% unless profile/account config overrides it.
  - [x] Activate an account-scoped engine kill switch when loss threshold is breached.
  - [x] Use explicit reason code such as `ENGINE_DAILY_LOSS_LIMIT_EXCEEDED`.
  - [x] Store metadata: baseline equity, current equity, loss amount, loss percent, threshold percent, timestamp.
  - [x] Ensure entries are blocked immediately through `getEngineExecutionPermissions`.
  - [x] Ensure entry cancellation, protective exits, forced exits, and risk release remain allowed.
  - [x] Direct chart-signal runner checks this guard before attempting entry execution.
  - [x] Scheduled/account maintenance checks this guard even when no new entry signal occurs.
  - [x] Add below-threshold, at-threshold, and above-threshold tests.
  - [x] Add idempotency test so only one kill switch is created per account/day.
  - [x] Add dashboard/status test exposing daily-loss halt reason.

- [x] **Task 7: Add multi-symbol allocation preview before order submission**
  - [x] For every actionable signal, calculate order allocation before submitting.
  - [x] Preview includes symbol, entry, stop, target, approved quantity, risk amount, buying power required, percent of equity, and cap/rejection reasons.
  - [x] Preview uses the same sizing formula as `evaluateRiskDecision`.
  - [x] Process multi-symbol signals in deterministic priority order.
  - [x] Recompute cash, gross exposure, open risk, symbol exposure, and active reservations before each order attempt.
  - [x] Reservation/order for the first symbol reduces available allocation for later symbols in the same tick.
  - [x] If limits reject the order, preview shows why and no order is submitted.
  - [x] Log/include preview in runner outcome for UI/status.
  - [x] Test two simultaneous signals where both fit.
  - [x] Test two simultaneous signals where first consumes enough risk/cash to reject or reduce second.
  - [x] Test `buyingPowerRequired` equals reserved `riskReservation.cashAmount`.

- [x] **Task 8: Extract reusable autonomous paper entry builder**
  - [x] Refactor `apps/web/lib/trading-engine/autonomous-paper-engine.ts` common risk/planning/order code.
  - [x] Preserve existing `executeAutonomousPaperEntryFromAnalysis` behavior if retained.
  - [x] Preserve existing idempotency keys/order behavior.
  - [x] Existing autonomous-paper-engine tests pass before adding new behavior.
  - [x] Verify: `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`.
  - [ ] Verify: `pnpm --filter web type-check` (currently blocked by known unrelated `lib/news/classify/sectors.ts` diagnostic).

- [x] **Task 9: Add `executeAutonomousPaperEntryFromChartSignal`**
  - [x] Accept selected 2m `TradeCandidateSignal` plus quality/quote/bars/daily bars/profile/account context.
  - [x] Do not require `RulesBasedDecisionEvidence`.
  - [x] Persist setup signal using chart marker evidence.
  - [x] Prefer marker bar time for signal idempotency where practical.
  - [x] Use direct chart-signal quality score for risk candidate score.
  - [x] Reject invalid/unsupported signals without creating risk/order records.
  - [x] Still run risk evaluation and deterministic planning before order creation.
  - [x] Test valid 2m signal creates one paper entry.
  - [x] Test repeated `in` while active/pending does not duplicate orders.
  - [x] Test `out`, `watch`, and stale signals do not create orders.

### Checkpoint B — Direct execution adapter ready

- [x] Valid chart signals can flow through risk/planning in tests.
- [x] Invalid/repeated signals fail closed.
- [x] Existing rules-analysis autonomous tests still pass if legacy function remains.

## Phase 3 — Worker integration

- [x] **Task 10: Add `runAutonomousChartSignalForSymbol`**
  - [x] Combine 2m data loading, detection, selection, sequence classification, quality gate, and execution.
  - [x] Return structured outcomes: `ENTRY_CREATED`, `NO_SIGNAL`, `SEQUENCE_IGNORED`, `QUALITY_REJECTED`, `RISK_REJECTED`, `PLANNING_REJECTED`, `BLOCKED`, `ERROR`.
  - [x] Never call `runShadowAnalysisForSymbol`.
  - [x] Never fetch news.
  - [x] Log symbol, marker ID, strength, confidence, sequence outcome, and lifecycle outcome.
  - [x] Add runner tests with mocked market data/execution entrypoint.
  - [x] Test repeated `in` signals before exit do not execute twice.

- [x] **Task 11: Route autonomous scanner ticks to direct chart-signal runner**
  - [x] Update `apps/web/worker/watchlist-scanner.ts`.
  - [x] Autonomous mode calls `runAutonomousChartSignalForSymbol` for each watchlist symbol.
  - [x] Autonomous mode does not call `runShadowAnalysisForSymbol`.
  - [x] Decide and document non-autonomous mode behavior: preserve shadow analysis or remove scanner analysis entirely.
  - [x] Update `apps/web/worker/__tests__/watchlist-scanner.test.ts`.
  - [x] Test autonomous branch uses direct runner.
  - [x] Test non-autonomous branch behavior remains explicit.

### Checkpoint C — Autonomous entry skips shadow analysis

- [x] Autonomous scanner path does not run rules/shadow analysis.
- [x] Watchlist symbols still iterate correctly.
- [x] Repeated entry signals before exit are handled safely.
- [x] Focused tests pass:
  - [x] `pnpm --filter web test lib/trading-engine/__tests__/chart-signal-entry.test.ts`
  - [x] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-chart-signal-runner.test.ts`
  - [x] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
  - [x] `pnpm --filter web test worker/__tests__/watchlist-scanner.test.ts`

## Phase 4 — Sequence persistence, observability, operations

- [x] **Task 12: Persist or journal chart-signal sequence events**
  - [x] Decide whether structured logs are enough for v1.
  - [x] Ensure every selected signal and repeated-signal outcome is observable.
  - [x] Ensure entry sequence can be reconstructed from records/logs.
  - [x] If adding a DB model, add migration, indexes, and tests. (Not needed for v1; structured logs are the chosen persistence/audit trail.)

- [x] **Task 13: Connect `out` signals to exit-management planning**
  - [x] V1: `out` signals never create entries.
  - [x] V1: `out` signals suppress new entries until newer valid `in` or closed/cooldown state.
  - [x] V1: `out` signals are logged with marker ID and confidence.
  - [x] Future: decide whether `out` cancels pending entry, tightens stop, or exits open trade.

- [x] **Task 14: Update runbook for direct 2m chart-signal autonomous mode**
  - [x] Document autonomous entry skips rules/shadow analysis.
  - [x] Document 2m interval behavior and completed-candle policy.
  - [x] Document repeated `in` signal handling.
  - [x] Document `out` signal behavior.
  - [x] Document expected outcome/skip reason codes.
  - [x] Document rollback by disabling `TRADING_ENGINE_AUTONOMOUS_PAPER` or account execution tasks.

### Checkpoint D — Ready for paper forward test

- [x] Autonomous mode bypasses shadow/rules analysis for entry.
- [x] Direct 2m chart signals are the only autonomous entry trigger.
- [x] Repeated `in` signals do not create duplicate entries before exit.
- [x] `out` signals suppress entries and are observable.
- [x] Held positions exit 30 minutes before market close.
- [x] No new autonomous entries are opened at/after the forced exit cutoff.
- [x] Account daily loss around 2% activates the engine kill switch and blocks new entries.
- [x] Exits/protective order management remain allowed after a daily-loss halt.
- [x] Each entry signal shows the planned buying power/cash allocation before order submission.
- [x] Multi-symbol signals consume shared cash/risk limits sequentially and deterministically.
- [ ] `pnpm --filter web type-check` passes. (Blocked by known unrelated `lib/news/classify/sectors.ts` missing `technologyServices` keywords.)
- [x] `pnpm --filter web test` passes or unrelated failures are documented.
- [ ] Human approval for paper-only forward run.

## Open Questions to Resolve Before Implementation

- [x] Should autonomous direct mode still run shadow analysis in parallel for observability, or skip it entirely when autonomous is enabled?
  - Decision: skip shadow/rules analysis entirely when autonomous mode is enabled. Autonomous entry uses only the direct 2m chart-signal path; non-autonomous scanner mode can still run shadow analysis.
- [x] Use `1d` or `5d` range for 2m bars?
  - Decision: use `1d` for 2m bars (`AUTONOMOUS_ENTRY_RANGE = "1d"`). This keeps the autonomous entry path fast and focused on today’s completed 2m candles.
- [x] Should standalone `volume_expansion` ever trigger entry, or only confirm another same-bar `in` signal?
  - Explanation: `volume_expansion` means a bullish candle printed above VWAP with volume above the configured expansion ratio. It is useful evidence that participation is increasing, but by itself it does not prove a breakout/reclaim/range expansion. In the current detector it emits an `in` marker with low confidence (`50`), so the autonomous quality gate rejects it by default (`minConfidence = 60`). Treat it as confirmation/observability unless paired with a stronger same-bar entry marker or thresholds are intentionally changed.
- [x] Should same-bar `out` always veto same-bar `in`?
  - Decision: yes. Same-bar `in`/`out` conflict fails closed and skips entry with `OUT_SIGNAL_VETO`; ambiguity should not create an autonomous order.
- [x] Should repeated `strong` `in` signals tighten stops or only log confirmation?
  - Decision: only log confirmation in v1. Do not tighten stops or pyramid from repeated `in` signals until trade-management rules are designed and tested separately.
- [x] Do we need explicit DB persistence for signal sequences in v1?
  - Decision: no. Use structured runner logs plus existing durable records (`setupSignalRecord`, risk decisions, plans, orders, trade episodes) for v1. Add explicit sequence persistence later only if UI replay/audit requirements demand it.
- [x] Should an `out` signal cancel a pending entry order in v1, or only suppress new entries?
  - Decision: only suppress new entries in v1. Do not cancel pending orders from chart `out` markers yet; cancellation/tightening/exit routing should be a separate trade-management feature.
