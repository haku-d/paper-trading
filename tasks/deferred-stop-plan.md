# Implementation Plan: Deferred Protective-Stop Placement

## Overview

The current engine places the protective stop immediately after the entry fills. The stop is a `STOP MARKET` order that fires whenever the bid touches the stop price — including the same bar that contained the entry fill. The combination of (a) intra-bar volatility and (b) within-bar stop-out at the bar's worst tick produces systematic underperformance on momentum entries.

The fix is to **defer protective-stop placement until the bar that contains the entry fill has closed**, anchor the stop price to that bar's close (preserving the planned risk distance), and re-anchor the observation window's deadline to bar-1 close.

```
Before:
17:55  Bar 0 closes; signal triggers, entry order submitted.
18:00  Entry fills mid-bar @ $60.13. → protective stop submitted @ $60.08 immediately.
18:02  Stop fires mid-bar @ $60.05 — stopped out at the worst tick of bar 1.
       (planned stop distance was $0.05; realized loss was $0.08 = 1.6R)

After:
17:55  Bar 0 closes; signal triggers, entry order submitted.
18:00  Entry fills mid-bar @ $60.13. → NO stop yet. Entry bar close scheduled.
18:05  Bar 1 closes @ $60.20. → protective stop placed @ $60.20 - $0.05 = $60.15.
18:10  Bar 2 trades; stop watches, fires only on a fresh bar.
18:15  Bar 3 deadline. If still open, force-close.
```

The risk envelope (planned risk distance) is preserved. The reference price is what actually happened in the entry bar, not a guess about where the entry would fill. The stop can tighten (if entry bar closed strongly) or tighten further (if entry bar closed weak) — but it cannot be **wider** than the planned distance, and it never fires intra-bar against the entry fill.

## Current Behavior

`autonomous-fill-reconciler.ts → reconcileFill()` calls `attachProtectionForEntryFill()` synchronously after the entry fill commits. `attachProtectionForEntryFill()` immediately creates a `STOP MARKET` order with the planned stop price. Result: stop is live within milliseconds, but on the same bar as the entry fill, exposing the position to within-bar stop-out.

## Desired Behavior

1. **Entry fill commits.** Trade episode status → `OPEN`. `protectiveStopScheduledFor` set to `entry_bar_close_at` (i.e., the open-time of the entry bar + `bar_interval_ms`). `observationDeadline` re-anchored to `protectiveStopScheduledFor + windowBars × barIntervalMs`.

2. **No protective stop order is created at fill time.** The `PROTECTIVE_STOP` leg is reserved on the trade episode with `orderId: null`, just like the current post-fix behavior for `TARGET`.

3. **At every poll**, the engine runs `runDeferredProtectiveStopPlacement()`. It finds trade episodes where:
   - `status = 'OPEN'`
   - `protectiveStopScheduledFor <= now`
   - no live protective stop order exists
   
   For each such episode, it fetches the entry bar's close price (via `marketDataService.getBars()` or reads from a cached bars table), computes `entry_bar_close - planned_risk_distance`, normalizes to tick, and creates the stop order. Idempotent on re-run via stable `clientOrderId = "protective-stop-deferred:{planId}"`.

4. **The protective stop fires normally** once placed. Its `exitReason` is `stop`. The existing OCO/inline reconciliation logic handles the fill.

5. **The observation window sweep continues to work** as today, with the new deadline anchor. If the deadline passes and the position is still open with no stop having fired, force-close at market.

6. **Restart-safe.** A worker restart between fill and bar-close does not lose the deferred placement. The next poll after bar-close re-derives the placement deterministically.

## Architecture Decisions

- **Use the existing `TradeEpisode` schema, add two columns.** `protectiveStopScheduledFor: DateTime?` (when to place the deferred stop) and `entryBarClose: Decimal?` (the bar-1 close anchor, set when the stop is placed — useful for journal/debug).
- **Use the existing `attachProtectionForEntryFill` flow for non-deferred paths.** Manual dashboard orders, legacy trades, and any non-autonomous entry still get immediate-stop behavior via the existing function. Only autonomous-paper entries use the deferred path.
- **Run the deferred placement on the order-monitor poll cycle** alongside the existing observation sweep. The work is idempotent and the volume is bounded by the number of open trades with pending deferred placements.
- **Don't pre-fetch bars at trade-episode creation.** The bars are fetched at placement time, which is at most `bar_interval_ms` (default 5 minutes) after entry fill. The trade planner already has a bar series at signal time; we can pass it through if we want to avoid the fetch, but the simpler design is to fetch fresh bars on demand.
- **Entry-bar close is computed from `fill.filledAt` plus `bar_interval_ms`** rounded up to the next bar boundary. This is the simplest possible heuristic and works because bar boundaries are regular (every 5 minutes from the market open).
- **The planned risk distance is preserved.** Stop price = `entry_bar_close - (entry_limit - planned_protective_stop)`. This guarantees the stop is **at least** the planned distance below the entry bar close, never wider.

## Task List

### Phase 1: Schema and supporting types

- [ ] Task 1: Add `protectiveStopScheduledFor` and `entryBarClose` columns to `TradeEpisode` schema. Generate migration.
- [ ] Task 2: Add the same columns to the `TradeEpisodeRecord` type in `trade-lifecycle.ts`.
- [ ] Task 3: Update `createOrLinkTradeEpisodeForPlan()` to accept and persist `protectiveStopScheduledFor` from the reconciler.

### Phase 2: Reconciler defers the stop

- [ ] Task 4: In `reconcileFill()` for the `ENTRY` branch, do NOT call `attachProtectionForEntryFill`. Instead, set `protectiveStopScheduledFor = fill.filledAt + bar_interval_ms` (rounded up to the next bar boundary) and `observationDeadline = protectiveStopScheduledFor + observationWindowBars × barIntervalMs`. Consume risk reservation as today.
- [ ] Task 5: Update the entry-fill journal event payload to include `protectiveStopScheduledFor` and the new `observationDeadline`.
- [ ] Task 6: Update `attachProtectionForEntryFill` to remain a no-op for autonomous entries (or mark it deprecated). For manual/non-autonomous paths, it continues to place the stop immediately. Add a `deferred: boolean` flag so callers can choose.

### Phase 3: Deferred-placement worker function

- [ ] Task 7: New file `lib/trading-engine/deferred-protective-stop.ts`. Function `runDeferredProtectiveStopPlacement({ accountId?, now? })` finds eligible episodes, computes the bar-close price, and creates the stop order.
- [ ] Task 8: Add a stable `clientOrderId = "protective-stop-deferred:{planId}"` so re-runs are no-ops via `Order.upsert`.
- [ ] Task 9: Wire the function into `startOrderMonitor()` so it runs on every poll alongside the observation sweep.

### Phase 4: Tests

- [ ] Task 10: Update `autonomous-fill-reconciler.test.ts` to assert that the entry-fill path does NOT call `attachProtectionForEntryFill`, instead sets `protectiveStopScheduledFor` and persists the new `observationDeadline`.
- [ ] Task 11: Update `autonomous-paper-engine.test.ts` for the `attachProtectionForEntryFill` change (mark deprecated or test the new flag).
- [ ] Task 12: New `__tests__/deferred-protective-stop.test.ts` covering: episode with deadline in past and no stop → stop placed; episode with stop already placed → no-op; episode past deadline with no stop → still places stop (deferred placement has its own priority); restart idempotency; bar-close computation correctness.

### Phase 5: Documentation and rollout

- [ ] Task 13: Add a brief note in the runbook explaining the new deferred-stop semantics.
- [ ] Task 14: Verify the full test suite + type-check pass.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Bar close anchor is mis-computed (wrong bar boundary) | High — stop fires at wrong level | Use explicit `barIntervalMinutes` from the profile; test the rounding logic with multiple fill times |
| The deferred placement sweep runs late | Medium — extra minutes of unprotected exposure | Poll cycle is 5 s; user-configurable; placement is idempotent |
| Existing tests for `attachProtectionForEntryFill` break | Low — they're testing the legacy path | Keep `attachProtectionForEntryFill` working; just stop calling it from the autonomous reconciler |
| Trades created before this change lose their stops | High — manual trades already have stops placed immediately | No data migration: existing trades have `protectiveStopScheduledFor IS NULL` and use the existing behavior; only new autonomous entries go through the deferred path |

## Open Questions

- **Manual (non-autonomous) dashboard entries:** should they also use deferred placement, or only autonomous entries? My recommendation: only autonomous. Manual entries are user-initiated and the user is responsible for placing stops themselves. Deferred placement would be a behavior change for users.
- **What if the entry bar close price is unavailable** (e.g., market data outage)? Fallback: place the stop at the planned price (`signal.invalidationPrice`) and emit a `JOURNAL` event noting the fallback. Don't fail the placement.

## Recommended First Implementation Slice

1. Phase 1 (schema + types). One migration. ~30 min.
2. Phase 2 (reconciler defers the stop). ~1 hour. Update existing tests.
3. Phase 3 (deferred-placement worker function). ~1 hour. New test file.
4. Phase 4 (test updates). ~30 min.
5. Phase 5 (docs). ~15 min.

Total: ~3.5 hours.
