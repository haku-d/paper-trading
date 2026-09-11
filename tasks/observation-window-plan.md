# Implementation Plan: Observation-Window Exit + Forward-Performance Analytics

## Overview

Replace the current autonomous paper exit behavior — which places both a protective stop and a take-profit target order at entry fill and lets OCO close on whichever fills first — with an observation-window exit model:

1. **At entry fill**, attach only the structural/ATR protective stop. No target leg is submitted.
2. **While the trade is open**, evaluate the position after each completed bar against a configurable **observation window** (in bars). Default = 3 bars.
3. **At the deadline bar**, if momentum is not strongly continuing (deferred to a later iteration — see Open Questions), close the position. In v1 the deadline is a hard, fixed-time exit regardless of price action.
4. **Add a forward-performance matrix** to the replay/backtest path so every historical momentum signal records return, MAE, and MFE at +1, +2, +3, +4, +6, +9, and +12 bar horizons. This makes the window-length parameter empirically defensible instead of an assumption.

The result is a clean baseline (fixed N-bar window, default 3) plus the measurement apparatus required to validate whether 3 bars is actually optimal versus 1, 2, 4, 6, 9, or 12.

This change ships **two slices together**:

- **(a) Forward-performance analytics** across horizons — produces the evidence.
- **(b) Fixed-N-bar observation-window exit** in the live engine — the clean baseline implementation.

The **dynamic continuation gate at the deadline** (price > VWAP, EMA20, no lower-low, healthy volume, profit threshold) is explicitly **deferred** until the baseline is measured. Building it now would be over-engineering before the momentum signal's edge at different holding periods is known.

## Current Behavior

Relevant files:

- `apps/web/lib/trading-engine/trade-planning.ts`
  - `buildDeterministicTradePlan()` emits a three-leg bracket: `entry` (LIMIT BUY), `protectiveStop` (STOP SELL), `target` (LIMIT SELL), plus a `timeExitAt` set to the XTSE forced-flatten time.
- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`
  - `attachProtectionForEntryFill()` creates both the protective stop and target orders immediately after the entry fill.
- `apps/web/lib/trading-engine/autonomous-fill-reconciler.ts`
  - On entry fill, calls `attachProtectionForEntryFill()` with both legs. On exit fill, closes via `closeAutonomousPaperTrade()` which uses OCO to cancel the sibling.
- `apps/web/lib/trading-engine/trade-lifecycle.ts`
  - `TradeEpisodeStatus` enum is `OPEN | CLOSED | CANCELED | FAULTED`. `TradeEpisode` already tracks `mae` and `mfe` from `updateTradeExcursionMetrics()`.
  - `OrderLegRole` enum is `ENTRY | PROTECTIVE_STOP | TARGET | TIME_EXIT | EMERGENCY_EXIT`. The `TIME_EXIT` leg is reserved at episode-link time but no order is ever created with that role.
- `apps/web/lib/trading-engine/backtesting.ts`
  - `BacktestTradeResult` records a single realized P&L from one pre-orchestrated `outcome` (entry price, exit price, exit reason, exit time). It does **not** sweep forward returns or MAE/MFE at multiple bar horizons.

## Desired Behavior

### Live engine (slice b)

After an autonomous paper entry fill:

1. Submit/resize the protective stop for the filled entry quantity — same as today.
2. **Do not submit a target order.** The `target` field on the plan still exists (for backtests and for a future dynamic gate) but is not converted into a paper order at entry fill.
3. Record the **observation-window deadline** on the trade episode: `openedAt + (observationBars × barIntervalMs)`. Default 3 bars on a 5-minute intraday bar = 15 minutes. Make `observationBars` a profile-level parameter so backtests can vary it without code changes.
4. Run a **per-bar evaluation loop** as part of `startOrderMonitor()`:
   - For each open trade whose deadline has not been reached, evaluate the latest completed bar: did price print below the protective stop? If yes → exit at the next fill attempt (the stop order already in the market will fill; this loop is just an early-warning / journaling hook).
   - For each open trade whose deadline **has been reached**, force-close the position at market (a new EMERGENCY_EXIT-equivalent leg) with exit reason `"window_expired"`.
5. Keep all behavior idempotent across worker restarts: the deadline is computed from `openedAt + bars × barIntervalMs`, so a restart re-derives the deadline deterministically.

### Backtester (slice a)

Extend the replay/backtest path so that for every historical signal the engine records:

```
| Horizon | Avg Return | Win Rate | MAE | MFE | Trades |
| ------- | ---------: | -------: | --: | --: | -----: |
| +1 bar  |            |          |     |     |        |
| +2 bars |            |          |     |     |        |
| +3 bars |            |          |     |     |        |
| +4 bars |            |          |     |     |        |
| +6 bars |            |          |     |     |        |
| +9 bars |            |          |     |     |        |
| +12 bars|            |          |     |     |        |
```

Each row is computed by replaying the signal into a deterministic intraday bar stream and observing close-to-close return, max adverse excursion, and max favorable excursion at the specified bar offset from entry. The existing replay path already produces a single realized P&L; the new function sweeps horizons without changing that.

## Architecture Decisions

- **Window length is a profile parameter**, not a hardcoded constant. Default = 3 in `DEFAULT_TRADING_PROFILE`. Backtests can sweep 1/2/3/4/6/9/12 without code changes.
- **The structural stop is always attached at entry fill.** The window is the *maximum* observation window, not the stop-loss. The stop is the immediate protection.
- **No target order at entry fill in v1.** The `target` field on `TradePlanContract` is preserved (so backtests and a future dynamic gate can still use it) but `attachProtectionForEntryFill()` no longer creates a target order. The `TARGET` leg is still created in `createOrLinkTradeEpisodeForPlan()` for symmetry, but with `orderId: null` — the leg is reserved, not submitted.
- **`timeExitAt` stays as the end-of-session forced flatten.** It is *not* the observation window. A trade that survives the observation window continues to live until either (a) the stop fills, or (b) the XTSE forced flatten at 15:50 ET.
- **Forward performance is computed in a pure function** (`sweepForwardPerformance`) that does not touch the database. It accepts a list of historical signals and the intraday bar series, and returns a `ForwardPerformanceTable` indexed by horizon in bars. Persistence to `engineMetric` is a thin wrapper.
- **Horizons are encoded as a constant array** at module scope: `[1, 2, 3, 4, 6, 9, 12]`. Easy to extend, easy to test.
- **MAE/MFE are computed in price space** (not R-multiples) at v1 to match the user's reference table. R-normalization is a follow-up.

## Task List

### Phase 1: Forward-performance analytics (slice a)

- [ ] Task 1: Add a `ForwardPerformanceTable` Zod schema and TypeScript types in `pipeline-contracts.ts` (or a new `analytics-contracts.ts` file).
- [ ] Task 2: Implement `sweepForwardPerformance({ signals, barsBySymbol, horizons })` as a pure function in `lib/trading-engine/forward-performance.ts`.
- [ ] Task 3: Compute per-horizon metrics: average return, win rate (return > 0), MAE (min low minus entry, negative), MFE (max high minus entry, positive), trade count.
- [ ] Task 4: Add unit tests for `sweepForwardPerformance` covering: missing bar coverage (returns `null` for that horizon), exact horizon hit, horizon past available data (clamped), mixed winners/losers, MAE/MFE sign convention.

### Checkpoint: Forward-performance table computes correctly

- [ ] `pnpm --filter web test lib/trading-engine/__tests__/forward-performance.test.ts` passes.
- [ ] Output schema validates against the new Zod contract.

### Phase 2: Profile parameter for window length

- [ ] Task 5: Add `observationWindowBars: number` and `barIntervalMs: number` (or `barIntervalMinutes: number`) to `TradingProfileSnapshotSchema.quality` (or a new `observation` block). Default = 3 bars and 5 minutes respectively.
- [ ] Task 6: Validate the new profile fields and add a default in `DEFAULT_TRADING_PROFILE`.
- [ ] Task 7: Update `buildDeterministicTradePlan()` to compute and emit an `observationDeadline` field on the plan (relative to entry, in bars × bar interval).
- [ ] Task 8: Add unit tests for the new profile field defaults and `observationDeadline` computation.

### Checkpoint: Profile parameter round-trips through plan

- [ ] Profile schema validates with the new fields.
- [ ] Trade plan carries an `observationDeadline` derived from the profile.

### Phase 3: Engine — observation-window exit (slice b)

- [ ] Task 9: Persist `observationDeadline` on the `TradeEpisode` row at entry-fill link time. Schema change: add nullable `observationDeadline: DateTime?` on `TradeEpisode` (with migration).
- [ ] Task 10: Modify `attachProtectionForEntryFill()` to skip target order creation. The `TARGET` leg is still linked with `orderId: null` for symmetry and future use.
- [ ] Task 11: Add `exitTradeEpisode({ tradeId, exitReason, now })` to `trade-lifecycle.ts` to force-close a trade at the deadline (closes the episode, cancels the protective stop, releases risk reservation).
- [ ] Task 12: Add a `runObservationWindowSweep({ accountId?, now })` worker function in `lib/trading-engine/observation-window.ts` that finds open trades past their `observationDeadline` and force-closes them with exit reason `"window_expired"`.
- [ ] Task 13: Wire `runObservationWindowSweep` into the existing `startOrderMonitor()` poll cycle.
- [ ] Task 14: Add `WINDOW_EXPIRED` to the set of recognized exit reasons in journal events and dashboard trade listings.

### Checkpoint: Live engine observes the window and force-closes at the deadline

- [ ] Entry fill attaches the protective stop and records `observationDeadline`.
- [ ] No target order is submitted at entry fill.
- [ ] On deadline, the trade closes with exit reason `"window_expired"`.
- [ ] Idempotency: repeated sweeps do not double-close a trade.

### Phase 4: Backtester integration

- [ ] Task 15: Extend `ReplayBacktestResult` with `forwardPerformance: ForwardPerformanceTable`.
- [ ] Task 16: In `runReplayBacktest`, after computing per-trade results, sweep forward performance using each signal's planned entry bar time and the symbol's intraday bar series.
- [ ] Task 17: Persist the forward-performance table as `engineMetric` rows so it shows up in the metrics dashboard.
- [ ] Task 18: Add a test that runs a synthetic dataset with known returns and asserts the per-horizon numbers match.

### Checkpoint: Replay backtest produces a forward-performance table

- [ ] `pnpm --filter web test lib/trading-engine/__tests__/backtesting.test.ts` passes with the new field.
- [ ] The persisted backtest row carries a `forwardPerformance` JSON field with the expected horizons.

### Phase 5: Documentation and rollout

- [ ] Task 19: Update `docs/api.md` (if applicable) and add a short note in `PHASE_6_PLAN.md` describing the new observation-window semantics.
- [ ] Task 20: Verify the full test suite passes: `pnpm --filter web test`.
- [ ] Task 21: Verify TypeScript build passes: `pnpm --filter web type-check`.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Window-expired exit causes oversell if position already partially closed by stop | High | Reuse existing `preventOversellQuantity` and the OCO cancel pattern from `applyOcoExitFill`. |
| Worker restart between deadline calculation and force-close | Medium | `observationDeadline` is persisted on the trade episode; the sweep re-derives from `openedAt + N × barIntervalMs`, so restarts are idempotent. |
| `sweepForwardPerformance` uses bar data not present in the backtest fixture | Medium | Per-horizon result is `null` if the bar at that offset is missing; tests cover this. |
| Removing target order breaks existing dashboard UI that expects two exit legs | Medium | Keep the `TARGET` leg row in `TradeOrderLeg` with `orderId: null` so UI can render the role. Add a unit test asserting the leg exists. |
| Profile schema change breaks existing persisted profiles | Low | New field is optional in the Zod schema (or has a default), so existing rows validate unchanged. |
| Backtester takes materially longer because of bar sweeps | Low | Pure function over a finite bar array; performance is acceptable for 1000 signals × 12 horizons. |

## Continuation gate (slice c) — implementation status

Implemented and shipped behind `profile.observation.continuationGate.enabled = false` (default). All five clauses (priceAboveVwap, priceAboveEma20, noLowerLow, healthyVolume, profitThresholdBps) are wired into `runObservationWindowSweep`; on HOLD the deadline is atomically extended (snapped to the next bar boundary) up to `maxExtensions` times. Replay evaluator lives in `lib/trading-engine/continuation-gate-replay.ts` and produces `gateHeldFraction`, `baselineOutcomeReturn`, `gateOutcomeReturn`, and `improvement` so the operator can defend flipping `enabled: true` with empirical evidence. Documentation: `apps/web/docs/runbooks/trading-engine-operations.md` § "Continuation gate".

## Open Questions

- Should the `observationDeadline` be computed from `openedAt` (the first entry fill) or from the trigger bar time? **Current decision: `openedAt`**, since it is the actual fill time and matches what the live worker sees.
- Should the `target` field on `TradePlanContract` be removed entirely, kept as optional, or kept as required-but-unused? **Current decision: kept as required** to avoid breaking the contract; downstream code treats it as optional now that no order is created from it.
- For forward performance, should we also record R-multiples instead of (or in addition to) raw return? **Deferred to a later iteration.** Raw return at price-level MAE/MFE matches the user's reference table.
- Should the deadline-sweep run on every order-monitor poll (every 5 s) or only at the next 5-minute bar boundary? **Current decision: every poll** for simplicity. The deadline check is a date comparison and the force-close is idempotent, so the cost is negligible.

## Recommended First Implementation Slice

Per the user's explicit direction, ship (a) and (b) together:

1. Add `observationWindowBars` to the profile with default 3.
2. Implement `sweepForwardPerformance` with unit tests.
3. Add `observationDeadline` to the trade plan and trade episode.
4. Modify `attachProtectionForEntryFill` to skip target order creation.
5. Add `exitTradeEpisode` and `runObservationWindowSweep` in the worker.
6. Wire the sweep into `startOrderMonitor`.
7. Extend `ReplayBacktestResult` with `forwardPerformance` and persist it.
8. Run the focused test suites and the full suite.

Once shipped, the team can run the replay backtest over a historical dataset and read the forward-performance table to determine whether 3 is actually the optimal window, or whether the empirical evidence favors 1, 2, 4, 6, 9, or 12. The dynamic continuation gate (slice c, deferred) becomes a tractable next step because it is now grounded in measurement.
