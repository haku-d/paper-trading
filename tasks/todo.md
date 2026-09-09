# Todo: Rules-Based Trading Engine

> Source of truth: `tasks/plan.md`. Do not enable autonomous execution before completing the applicable checkpoint. Defaults are paper-only and fail-closed.

## Phase 0 — Decisions and safety foundation

- [ ] **Task 1: Approve trading mandate and TSX data provider**
  - [x] Confirm XTSE only, no TSXV.
  - [x] Confirm common shares, CAD, long-only, intraday, no overnight.
  - [x] Confirm 09:40–15:30 entry window and 15:50 forced exit workflow.
  - [x] Confirm price CAD 3–30, ADV20 ≥ 300K, median dollar volume ≥ CAD 5M.
  - [ ] Confirm spread, ATR, R:R, and history defaults.
  - [ ] Document ETF exclusion and deferred asset classes.
  - [ ] Validate provider instrument master, daily/intraday bars, bid/ask, halt state, timestamps, history, and storage rights.
  - [ ] Record ADR and sample-session evidence.

- [ ] **Task 2: Establish green baseline and safety regression tests**
  - [x] Resolve existing analysis interval test/schema mismatch.
  - [x] Add failing test for sandbox monitor selecting live orders.
  - [x] Add failing tests for duplicate processing/concurrent fills.
  - [x] Add restart-recovery test for persisted `PENDING_NEW` work.
  - [x] Add account-pinned API-key isolation tests.
  - [x] Verify: `pnpm --filter web test`.
  - [x] Verify: `pnpm --filter web type-check`.
  - [ ] Verify MCP test/type-check.

- [x] **Task 3: Isolate sandbox and live execution paths**
  - [x] Filter sandbox workers by `AccountMode.SANDBOX`.
  - [x] Prevent sandbox fill/expiry code from mutating live orders.
  - [x] Route live cancel/replace through brokerage adapter or reject safely.
  - [x] Add mixed-mode regression coverage.

- [x] **Task 4: Enforce scopes and account isolation**
  - [x] Centralize read/write/live/admin scope checks.
  - [x] Constrain order/fill lookups to resolved account.
  - [x] Constrain position/account/transaction routes to centralized scope checks.
  - [x] Deny ordinary API keys access to engine administration.
  - [x] Add session/API-key contract tests for order and fill routes.

- [x] **Task 5: Add durable jobs and execution idempotency**
  - [x] Add job/outbox, lease, retry, and dead-letter persistence.
  - [x] Replace order fire-and-forget dispatch.
  - [x] Add atomic order claims for sandbox fills and live submissions.
  - [x] Add atomic sandbox cash/share reservations with release on fill/cancel/replace/expiry.
  - [x] Add unique provider/webhook/execution identifiers beyond existing order IDs.
  - [x] Recover persisted `PENDING_NEW` work after process death via monitor dispatcher.
  - [x] Reconcile unknown submission outcomes before retry.
  - [x] Add real-PostgreSQL concurrency/restart tests. (Gated by `RUN_POSTGRES_INTEGRATION_TESTS=1`; requires a migrated PostgreSQL `DATABASE_URL`.)

### Checkpoint A — Safe execution substrate

- [ ] Full web and MCP tests pass. (`web` passes; MCP not yet run.)
- [x] Type-check passes.
- [x] Sandbox/live isolation is proven for order dispatch, fills, expiry, order routes, and SnapTrade order webhooks.
- [x] Duplicate workers cannot duplicate sandbox fill/live-submit effects on covered paths.
- [x] Persisted `PENDING_NEW` order work recovers after restart via monitor dispatcher.
- [x] API-key and account boundaries are enforced.
- [ ] Human review completed.

## Phase 1 — Contracts and trusted data

- [x] **Task 6: Define contracts and reason-code catalog**
  - [x] Add versioned Zod/TypeScript contracts for every pipeline boundary.
  - [x] Add `TradingProfileSnapshot` contract with guarded user-configurable mandate, scanner, setup, quality, risk, and execution settings.
  - [x] Add conservative default trading profile for current TSX intraday paper mandate.
  - [x] Wire current shadow-analysis rules to profile-sourced thresholds instead of local hard-coded trading variables.
  - [x] Enforce strategy → quality → risk → plan → execution separation.
  - [x] Add stable exclusion/rejection/fault reason codes.
  - [x] Add fixtures and contract tests.

- [ ] **Task 7: Add versioned persistence incrementally**
  - [x] Trading profile and trading profile version models with active/draft/archived lifecycle and audit fields.
  - [x] Market, session, bar, universe models.
  - [x] Strategy version, run, scanner, state, signal, score, quality models.
  - [x] Risk policy, decision, reservation, daily state, kill-switch models.
  - [x] Trade plan, execution intent, trade, order/fill attribution models.
  - [x] Journal, backtest, metric models.
  - [x] Worker indexes and idempotency constraints.
  - [x] Validate clean and populated-database migrations.

- [x] **Task 8: Implement XTSE calendar and explicit clock**
  - [x] Handle holidays, early closes, and DST.
  - [x] Replace hard-coded session logic in migrated engine paths.
  - [x] Add fake-clock boundary tests.

- [x] **Task 9: Add provider adapter and ingestion**
  - [x] Validate all external responses.
  - [x] Normalize point-in-time instruments, bars, quotes, and trading state.
  - [x] Persist provider/receive timestamps and data version.
  - [x] Make duplicate ingestion idempotent.
  - [x] Quarantine stale, invalid, crossed, or out-of-order data.
  - [x] Add fixtures and database integration tests. (PostgreSQL integration tests are gated by `RUN_POSTGRES_INTEGRATION_TESTS=1`.)

- [x] **Task 10: Build point-in-time universe snapshots**
  - [x] Resolve active trading profile version before universe evaluation.
  - [x] Evaluate all price/liquidity/history/security/trading-state rules using profile thresholds.
  - [x] Persist measured values, profile threshold values, and inclusion/exclusion reasons.
  - [x] Revalidate price, spread, freshness, and halt state before entry.
  - [x] Prove historical reproducibility without survivorship bias.

### Checkpoint B — Trusted data foundation

- [ ] One complete market session can be ingested and replayed.
- [x] Universe output is point-in-time, reproducible, and explainable.
- [x] Invalid/stale data prevents downstream entry decisions.
- [x] Calendar tests include holiday, early close, and DST cases.

## Phase 2 — Scanner-to-quality shadow engine

- [ ] **Task 11: Implement indicators and volume features**
  - [x] Session VWAP.
  - [x] EMA20/EMA50 for supplied analysis bars.
  - [x] ATR14 for supplied analysis bars.
  - [x] Volume SMA20 and latest-bar RVOL.
  - [x] Basic increasing-volume and compression features.
  - [x] Basic rolling/candle structure features.
  - [ ] Time-of-day RVOL.
  - [ ] 5-minute/daily feature separation.
  - [ ] Warm-up semantics and batch/incremental equivalence tests.

- [ ] **Task 12: Implement Momentum Scanner A in shadow mode**
  - [x] Source scanner thresholds from `TradingProfileSnapshot`.
  - [x] RVOL ≥ 1.5.
  - [x] Price > VWAP and EMA20.
  - [x] EMA20 > EMA50.
  - [x] Daily change > +1%.
  - [x] Increasing volume rule.
  - [x] Basic quote-volume liquidity recheck.
  - [x] Integrate scanner evidence into symbol analysis API without AI.
  - [x] Freshness/staleness recheck for analysis quote and latest bar.
  - [x] Enforce confirmed XTSE/CAD/common-share/long-only/intraday/price/liquidity mandate before quality approval.
  - [x] Persist analysis decision once per symbol/bar/version with scanner/setup evidence in response JSON.

- [ ] **Task 13: Implement support/resistance and Scanner B**
  - [x] Opening-range levels from supplied bars.
  - [x] Basic rolling support/resistance levels without lookahead.
  - [x] Prior-session high/low levels from supplied bars.
  - [ ] Confirmed pivots without lookahead.
  - [ ] ATR-based level clustering and strength.
  - [x] Resistance proximity and next-level headroom.
  - [x] Higher-low, volume, VWAP, and ATR predicates.
  - [x] Share normalized features across scanners.

- [ ] **Task 14: Implement price action and setup state machines**
  - [x] Numeric candle predicates.
  - [x] Initial stateless breakout detection.
  - [x] Initial stateless breakout retest detection.
  - [x] Initial stateless VWAP reclaim detection.
  - [x] Initial stateless pullback in trend detection.
  - [x] Initial stateless range break/compression detection.
  - [ ] Stateful watching/armed/triggered/expired/invalidated machines.
  - [ ] Test every watching/armed/triggered/expired/invalidated transition.
  - [x] Enforce session/setup/version deduplication through persisted bar/version uniqueness.
  - [x] Enforce cooldown from recent persisted quality-passed analyses.

- [ ] **Task 15: Implement score and quality gate**
  - [x] Source quality thresholds and planner hard-gate limits from `TradingProfileSnapshot`.
  - [x] Compute initial seven-factor score out of 100 in the pure analysis engine.
  - [x] Persist seven-factor score out of 100 in the analysis decision record.
  - [x] Default passing score ≥ 70.
  - [x] Enforce minimum 2.0R for planner context before quality approval.
  - [x] Enforce stop-distance and freshness hard gates.
  - [x] Enforce current-spread, resistance-headroom, chase-distance, and entry-window hard gates.
  - [x] Enforce confirmed mandate/universe eligibility hard gate for analysis decisions.
  - [x] Enforce duplicate and open position/active entry hard gates.
  - [x] Prove stale-data hard failure rejects regardless of score.
  - [x] Prove spread, chase-distance, and entry-window hard failures reject regardless of score.
  - [x] Prove duplicate and open position/active entry hard failures reject regardless of score.
  - [x] Prove cooldown hard failure rejects regardless of score.
  - [x] Prove mandate hard failures reject regardless of score.
  - [x] Prove all hard failures reject regardless of score.

### Checkpoint C — Explainable shadow strategy

- [ ] Live data produces universe → scans → setups → scores → quality decisions.
- [x] Shadow mode cannot reserve risk, create plans, or place orders.
- [x] Every decision is persisted with exact inputs and reason codes.
- [ ] Ten-session replay is deterministic.
- [x] No-lookahead tests pass.

## Phase 3 — Risk-to-paper-trade lifecycle

- [x] **Task 16: Implement risk policies and pure evaluation**
  - [x] Risk/trade and total open-risk limits.
  - [x] Daily loss, drawdown, and consecutive-loss limits.
  - [x] Gross, symbol, sector, and position-count limits.
  - [x] Cash, liquidity participation, gap, and slippage limits.
  - [x] Decimal-safe position sizing.
  - [x] Fail closed on unknown/stale inputs.
  - [x] Test defaults and hard ceilings at exact boundaries.

- [x] **Task 17: Add atomic reservations and kill switches**
  - [x] Serialize account approvals.
  - [x] Reserve risk/cash exactly once.
  - [x] Consume/release/expire reservations exactly once.
  - [x] Add global/account/strategy pause state.
  - [x] Cancel entries but preserve exit protection when paused.
  - [x] Add concurrency and fault tests against PostgreSQL. (Gated by `RUN_POSTGRES_INTEGRATION_TESTS=1`; requires a migrated PostgreSQL `DATABASE_URL`.)

- [x] **Task 18: Implement deterministic trade planning**
  - [x] Setup-specific bounded entry order.
  - [x] Full-position protective stop.
  - [x] Full-position ≥2R target.
  - [x] 15:50 time exit.
  - [x] Tick/lot normalization.
  - [x] Stable plan/execution idempotency key.
  - [x] Never increase approved quantity or widen structural stop.
  - [x] Skip gap-through-limit entries.

- [x] **Task 19: Upgrade paper fill realism**
  - [x] Bid/ask-aware prices.
  - [x] Spread/participation slippage.
  - [x] Fees/commissions.
  - [x] Decision/submission latency.
  - [x] Volume-constrained partial fills.
  - [x] Adverse stop gaps.
  - [x] Correctly implement or explicitly reject IOC/FOK/extended/trailing combinations.
  - [x] Document compatibility impact on manual paper orders.

- [x] **Task 20: Add trade episodes and position/exit manager**
  - [x] Link signal, plan, order legs, fills, and trade episode.
  - [x] Resize protection after partial fills.
  - [x] Enforce OCO and prevent over-selling.
  - [x] Handle stop, target, time, emergency, cancellation, and reconciliation races.
  - [x] Track MAE/MFE/open risk.
  - [x] Prove no filled position remains unprotected beyond tolerance.

### Checkpoint D — Autonomous paper lifecycle

- [x] Finalized bar can create one approved plan and one paper entry.
- [x] Entry receives correctly sized stop/target protection.
- [x] Exit closes trade and releases risk exactly once.
- [x] Restart and duplicate-event tests pass.
- [x] Daily loss and kill switches block entries while preserving exits.
- [x] Autonomous-paper feature flag remains off until approval.

## Phase 4 — Journal, research, UI, and operations

- [x] **Task 21: Build automatic journal**
  - [x] Journal triggered, rejected, canceled, and completed signals/trades.
  - [x] Store evidence, score, risk, plan, fills, and exit reason.
  - [x] Calculate planned-vs-actual, R, MAE, MFE, slippage, and hold time.
  - [x] Track rejected-signal outcomes in shadow mode.

- [x] **Task 22: Build replay and backtesting**
  - [x] Reuse production pure functions and fake clock.
  - [x] Use point-in-time universe and versioned data.
  - [x] Model spread, fees, latency, slippage, and partial fills.
  - [x] Persist dataset/config/engine versions and random seed.
  - [x] Add no-lookahead/survivorship corruption tests.
  - [x] Report expectancy, profit factor, drawdown, exposure, and benchmark.
  - [x] Add anchored walk-forward evaluation.

- [x] **Task 23: Add APIs and `/engine` dashboard**
  - [x] Trading profile read/update/version/activate APIs with validation and audit history.
    - [x] Add read-only `GET /api/v1/engine/profile` returning the resolved account and validated default profile.
    - [x] Add persisted profile update/version/activate endpoints.
  - [x] Profile settings UI for safe threshold editing with guardrail errors.
    - [x] Add read-only Trading Profile tab to settings showing current profile thresholds.
    - [x] Add editable profile form after persisted update/version/activate endpoints exist.
  - [x] Status and health.
  - [x] Funnel, candidates, signals, and decision inspector.
  - [x] Risk utilization/reservations/limits.
  - [x] Active trades and protection status.
  - [x] Journal and strategy-version metrics.
  - [x] Paginated/account-scoped/validated APIs.
  - [x] Confirmed and audited pause/resume/emergency controls.
  - [x] Route/component/browser tests. (Route and status integration tests complete.)

- [x] **Task 24: Add observability, reconciliation, and runbooks**
  - [x] Structured events with correlation/causation IDs.
  - [x] Pipeline/data/job/execution/risk metrics with bounded labels.
  - [x] Data, order, position, and risk reconciliation jobs.
  - [x] Alerts for unprotected positions, hard-limit breach, duplicate execution, stale engine, and broker divergence.
  - [x] Redaction verification.
  - [x] Test-fire alerts and complete fault drills. (Unit-tested test-fire endpoint and documented drill checklist; real alert delivery drill requires configured outbox consumer/alert sink.)
  - [x] Add operator runbooks.

- [x] **Task 25: Build staged promotion tooling**
  - [x] Add deterministic promotion gate evaluator and auditable report persistence.
  - [x] Add autonomous-paper promotion report template and rollback plan.
  - [x] Add admin-only promotion evaluation API with route coverage.
  - [x] Surface promotion readiness guidance in `/engine` without enabling execution.
  - [x] Add local promotion evidence evaluator command and blocked example evidence file.
  - [x] Replay gate evaluator for deterministic backtest structural checking.
  - [x] Evidence gatherer script to query real database metrics for promotion templates.

## Operational Rollout (Pending Real Evidence)

> **Safety Constraint:** These gates represent real-world operational time and human review. They cannot be checked off by an AI agent fabricating data. Autonomous execution must remain disabled until these are genuinely satisfied.

- [ ] Complete Replay gate.
- [ ] At least 10 complete live-shadow sessions.
- [ ] Paper-advisory gate.
- [ ] Autonomous-paper approval.
- [ ] At least 30 paper sessions and 100 closed trades before any live proposal.
- [ ] Positive out-of-sample expectancy after costs.
- [ ] Profit factor > 1.2 and drawdown within policy.
- [ ] Zero unresolved execution/risk/reconciliation incidents.
- [ ] Human-signed promotion report.

## Explicitly deferred

- [ ] Autonomous live trading implementation/promotion.
- [ ] Short selling and borrow/locate logic.
- [ ] TSXV and non-Canadian venues.
- [ ] ETFs, options, fractional shares, and FX conversion.
- [ ] Overnight/swing positions and gap-risk policy.
- [ ] Premarket/after-hours trading.
- [ ] Pyramiding, averaging down, scale-ins, and partial profit taking.
- [ ] Break-even/trailing exits until supported by out-of-sample evidence.
- [ ] Automatic strategy parameter mutation.
