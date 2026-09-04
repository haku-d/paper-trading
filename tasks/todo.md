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

- [ ] **Task 4: Enforce scopes and account isolation**
  - [x] Centralize read/write/live/admin scope checks.
  - [x] Constrain order/fill lookups to resolved account.
  - [ ] Constrain position/account/transaction routes to centralized scope checks.
  - [ ] Deny ordinary API keys access to engine administration.
  - [x] Add session/API-key contract tests for order and fill routes.

- [ ] **Task 5: Add durable jobs and execution idempotency**
  - [ ] Add job/outbox, lease, retry, and dead-letter persistence.
  - [x] Replace order fire-and-forget dispatch.
  - [x] Add atomic order claims for sandbox fills and live submissions.
  - [x] Add atomic sandbox cash/share reservations with release on fill/cancel/replace/expiry.
  - [ ] Add unique provider/webhook/execution identifiers beyond existing order IDs.
  - [x] Recover persisted `PENDING_NEW` work after process death via monitor dispatcher.
  - [ ] Reconcile unknown submission outcomes before retry.
  - [ ] Add real-PostgreSQL concurrency/restart tests.

### Checkpoint A — Safe execution substrate

- [ ] Full web and MCP tests pass. (`web` passes; MCP not yet run.)
- [x] Type-check passes.
- [x] Sandbox/live isolation is proven for order dispatch, fills, expiry, order routes, and SnapTrade order webhooks.
- [x] Duplicate workers cannot duplicate sandbox fill/live-submit effects on covered paths.
- [x] Persisted `PENDING_NEW` order work recovers after restart via monitor dispatcher.
- [ ] API-key and account boundaries are enforced. (Order/fill routes covered; remaining account/position/portfolio/transaction routes still need centralized checks.)
- [ ] Human review completed.

## Phase 1 — Contracts and trusted data

- [ ] **Task 6: Define contracts and reason-code catalog**
  - [ ] Add versioned Zod/TypeScript contracts for every pipeline boundary.
  - [ ] Enforce strategy → quality → risk → plan → execution separation.
  - [ ] Add stable exclusion/rejection/fault reason codes.
  - [ ] Add fixtures and contract tests.

- [ ] **Task 7: Add versioned persistence incrementally**
  - [ ] Market, session, bar, universe models.
  - [ ] Strategy version, run, scanner, state, signal, score, quality models.
  - [ ] Risk policy, decision, reservation, daily state, kill-switch models.
  - [ ] Trade plan, execution intent, trade, order/fill attribution models.
  - [ ] Journal, backtest, metric models.
  - [ ] Worker indexes and idempotency constraints.
  - [ ] Validate clean and populated-database migrations.

- [ ] **Task 8: Implement XTSE calendar and explicit clock**
  - [ ] Handle holidays, early closes, and DST.
  - [ ] Replace hard-coded session logic in migrated engine paths.
  - [ ] Add fake-clock boundary tests.

- [ ] **Task 9: Add provider adapter and ingestion**
  - [ ] Validate all external responses.
  - [ ] Normalize point-in-time instruments, bars, quotes, and trading state.
  - [ ] Persist provider/receive timestamps and data version.
  - [ ] Make duplicate ingestion idempotent.
  - [ ] Quarantine stale, invalid, crossed, or out-of-order data.
  - [ ] Add fixtures and database integration tests.

- [ ] **Task 10: Build point-in-time universe snapshots**
  - [ ] Evaluate all price/liquidity/history/security/trading-state rules.
  - [ ] Persist measured values and inclusion/exclusion reasons.
  - [ ] Revalidate price, spread, freshness, and halt state before entry.
  - [ ] Prove historical reproducibility without survivorship bias.

### Checkpoint B — Trusted data foundation

- [ ] One complete market session can be ingested and replayed.
- [ ] Universe output is point-in-time, reproducible, and explainable.
- [ ] Invalid/stale data prevents downstream entry decisions.
- [ ] Calendar tests include holiday, early close, and DST cases.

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
  - [ ] Prove all hard failures reject regardless of score.

### Checkpoint C — Explainable shadow strategy

- [ ] Live data produces universe → scans → setups → scores → quality decisions.
- [x] Shadow mode cannot reserve risk, create plans, or place orders.
- [x] Every decision is persisted with exact inputs and reason codes.
- [ ] Ten-session replay is deterministic.
- [x] No-lookahead tests pass.

## Phase 3 — Risk-to-paper-trade lifecycle

- [ ] **Task 16: Implement risk policies and pure evaluation**
  - [ ] Risk/trade and total open-risk limits.
  - [ ] Daily loss, drawdown, and consecutive-loss limits.
  - [ ] Gross, symbol, sector, and position-count limits.
  - [ ] Cash, liquidity participation, gap, and slippage limits.
  - [ ] Decimal-safe position sizing.
  - [ ] Fail closed on unknown/stale inputs.
  - [ ] Test defaults and hard ceilings at exact boundaries.

- [ ] **Task 17: Add atomic reservations and kill switches**
  - [ ] Serialize account approvals.
  - [ ] Reserve risk/cash exactly once.
  - [ ] Consume/release/expire reservations exactly once.
  - [ ] Add global/account/strategy pause state.
  - [ ] Cancel entries but preserve exit protection when paused.
  - [ ] Add concurrency and fault tests against PostgreSQL.

- [ ] **Task 18: Implement deterministic trade planning**
  - [ ] Setup-specific bounded entry order.
  - [ ] Full-position protective stop.
  - [ ] Full-position ≥2R target.
  - [ ] 15:50 time exit.
  - [ ] Tick/lot normalization.
  - [ ] Stable plan/execution idempotency key.
  - [ ] Never increase approved quantity or widen structural stop.
  - [ ] Skip gap-through-limit entries.

- [ ] **Task 19: Upgrade paper fill realism**
  - [ ] Bid/ask-aware prices.
  - [ ] Spread/participation slippage.
  - [ ] Fees/commissions.
  - [ ] Decision/submission latency.
  - [ ] Volume-constrained partial fills.
  - [ ] Adverse stop gaps.
  - [ ] Correctly implement or explicitly reject IOC/FOK/extended/trailing combinations.
  - [ ] Document compatibility impact on manual paper orders.

- [ ] **Task 20: Add trade episodes and position/exit manager**
  - [ ] Link signal, plan, order legs, fills, and trade episode.
  - [ ] Resize protection after partial fills.
  - [ ] Enforce OCO and prevent over-selling.
  - [ ] Handle stop, target, time, emergency, cancellation, and reconciliation races.
  - [ ] Track MAE/MFE/open risk.
  - [ ] Prove no filled position remains unprotected beyond tolerance.

### Checkpoint D — Autonomous paper lifecycle

- [ ] Finalized bar can create one approved plan and one paper entry.
- [ ] Entry receives correctly sized stop/target protection.
- [ ] Exit closes trade and releases risk exactly once.
- [ ] Restart and duplicate-event tests pass.
- [ ] Daily loss and kill switches block entries while preserving exits.
- [ ] Autonomous-paper feature flag remains off until approval.

## Phase 4 — Journal, research, UI, and operations

- [ ] **Task 21: Build automatic journal**
  - [ ] Journal triggered, rejected, canceled, and completed signals/trades.
  - [ ] Store evidence, score, risk, plan, fills, and exit reason.
  - [ ] Calculate planned-vs-actual, R, MAE, MFE, slippage, and hold time.
  - [ ] Track rejected-signal outcomes in shadow mode.

- [ ] **Task 22: Build replay and backtesting**
  - [ ] Reuse production pure functions and fake clock.
  - [ ] Use point-in-time universe and versioned data.
  - [ ] Model spread, fees, latency, slippage, and partial fills.
  - [ ] Persist dataset/config/engine versions and random seed.
  - [ ] Add no-lookahead/survivorship corruption tests.
  - [ ] Report expectancy, profit factor, drawdown, exposure, and benchmark.
  - [ ] Add anchored walk-forward evaluation.

- [ ] **Task 23: Add APIs and `/engine` dashboard**
  - [ ] Status and health.
  - [ ] Funnel, candidates, signals, and decision inspector.
  - [ ] Risk utilization/reservations/limits.
  - [ ] Active trades and protection status.
  - [ ] Journal and strategy-version metrics.
  - [ ] Paginated/account-scoped/validated APIs.
  - [ ] Confirmed and audited pause/resume/emergency controls.
  - [ ] Route/component/browser tests.

- [ ] **Task 24: Add observability, reconciliation, and runbooks**
  - [ ] Structured events with correlation/causation IDs.
  - [ ] Pipeline/data/job/execution/risk metrics with bounded labels.
  - [ ] Data, order, position, and risk reconciliation jobs.
  - [ ] Alerts for unprotected positions, hard-limit breach, duplicate execution, stale engine, and broker divergence.
  - [ ] Redaction verification.
  - [ ] Test-fire alerts and complete fault drills.
  - [ ] Add operator runbooks.

- [ ] **Task 25: Run staged promotion**
  - [ ] Replay gate.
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
