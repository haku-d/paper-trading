# Implementation Plan: Autonomous Paper Exit Management

## Overview

Improve the autonomous paper trading lifecycle so a filled entry is actively managed with both downside protection and profit-taking behavior. Today, `startOrderMonitor()` keeps polling order dispatch, fill simulation, fill reconciliation, and DAY expiry, but the autonomous entry-fill reconciliation path only submits the protective stop order. The planned target order exists in the trade plan, and the reconciler can close a trade if a target fill occurs, but no target order is currently created after entry fill.

The goal is to make autonomous paper trades behave like complete bracket-managed positions while preserving safety: every filled position must have stop protection, profit targets must not create oversell risk, and OCO behavior must prevent both stop and target from closing more shares than the current position.

## Current Behavior

Relevant files:

- `apps/web/worker/execution-plane.ts`
  - Starts `startOrderMonitor()` when `config.orderDispatch` is enabled.
- `apps/web/lib/trading/order-monitor.ts`
  - Every 5 seconds runs fill reconciliation, order dispatch, pending-order fills, and DAY expiry.
- `apps/web/lib/trading-engine/autonomous-fill-reconciler.ts`
  - On entry fill, calls `attachProtectionForEntryFill()` with both `protectiveStop` and `target` planned orders.
  - On exit fill, can close the trade for `PROTECTIVE_STOP` or `TARGET` roles.
- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`
  - `attachProtectionForEntryFill()` only creates the protective stop and returns `targetOrderId: null`.
- `apps/web/lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
  - Current test explicitly documents this as stop-only behavior.

## Desired Behavior

After an autonomous paper entry fill:

1. Submit/resize a protective stop sell order for the filled entry quantity.
2. Submit/resize a target take-profit sell limit order for the filled entry quantity.
3. Link both exit orders to the trade episode as `PROTECTIVE_STOP` and `TARGET` legs.
4. Let the existing order monitor fill whichever exit condition occurs first.
5. Use existing OCO lifecycle logic to cancel or prevent the sibling exit from double-closing the position.
6. Keep all behavior idempotent across worker restarts and repeated reconciliation attempts.

## Architecture Decisions

- Reuse the existing planned `targetOrder` from `TradePlanRecord`; do not recompute profit targets from current market price.
- Keep exit order creation inside `attachProtectionForEntryFill()` because the reconciler already calls it immediately after entry attribution context is available.
- Preserve stop-first safety: if target creation fails after stop creation, the trade should still have downside protection and the failure should be visible/retryable.
- Use stable client order IDs from the plan (`planId:protective-stop`, `planId:target`) for idempotent upsert behavior.
- Keep target orders as `SELL LIMIT` and continue using the sandbox limit-fill rule: target can only fill at or above the limit.
- Treat partial entry fills cumulatively: active stop quantity and active target quantity should converge to filled entry quantity without increasing beyond it.

## Task List

### Phase 1: Confirm lifecycle invariants

- [ ] Task 1: Audit OCO and trade-leg invariants for target exits
- [ ] Task 2: Add failing tests for target creation after entry fill

### Checkpoint: Target behavior is specified

- [ ] Tests fail for the current stop-only implementation for the expected reason.
- [ ] OCO sibling cancellation behavior is confirmed by existing or new tests.

### Phase 2: Implement target order attachment

- [ ] Task 3: Create/resize target take-profit order in `attachProtectionForEntryFill()`
- [ ] Task 4: Link target leg to the trade episode and journal target submission
- [ ] Task 5: Make partial-fill protection sizing symmetric for stop and target

### Checkpoint: Complete bracket orders after entry fill

- [ ] Entry fill reconciliation creates both stop and target orders.
- [ ] Repeated reconciliation remains idempotent.
- [ ] Partial entry fills resize exit quantities without overselling.

### Phase 3: Verify exit execution and UI visibility

- [ ] Task 6: Add tests for target fill closing trade and canceling sibling stop
- [ ] Task 7: Add/adjust order blotter expectations so target orders are visible and distinguishable
- [ ] Task 8: Add operational logging/journal events for missing or mismatched exit protection

### Checkpoint: End-to-end managed trade lifecycle

- [ ] Autonomous paper entry fills.
- [ ] Stop and target orders are submitted.
- [ ] Target fill closes the trade as `target`.
- [ ] Stop fill closes the trade as `stop`.
- [ ] Sibling exit cannot later close the already-closed trade.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Double sell / oversell when both stop and target are open | High | Rely on existing OCO preparation plus add explicit regression tests for sibling cancellation/prevention. |
| Target creation failure leaves position without profit-taking | Medium | Keep stop creation independent; log/journal target attach failure and allow reconciliation retry. |
| Partial fills cause exit quantities to exceed filled quantity | High | Use current active leg quantities and cumulative filled entry quantity; cap needed target qty to unprotected filled qty. |
| DAY expiry removes both exits before forced flatten | Medium | Verify `expireDayOrders()` plus time-exit/forced-flatten behavior; consider using profile execution TIF if GTC is desired later. |
| UI confusion between protective stop and take-profit sell orders | Low | Display order role if available, or at least ensure target `SELL LIMIT` is visible separately from stop `SELL STOP`. |

## Open Questions

- Should target orders be submitted immediately with stops in paper mode, even if the intended live broker path only supports stop-only protection?
- Should autonomous paper target/stop orders use `DAY` or `GTC`? Current plans use `DAY`, but intraday strategy likely relies on forced flatten rather than overnight persistence.
- Should the engine support staged targets later, or is full-position single target sufficient for MVP?
- Should missing target protection block new entries, trigger a warning only, or pause the autonomous engine?

## Recommended First Implementation Slice

Start with a narrow paper-only change:

1. Update the existing stop-only test to expect both a stop and target order.
2. Implement target order creation in `attachProtectionForEntryFill()` using the already-planned `target` object.
3. Link `targetOrderId` in `createOrLinkTradeEpisodeForPlan()`.
4. Add one target-fill OCO regression test.
5. Run focused tests:
   - `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
   - `pnpm --filter web test lib/trading-engine/__tests__/autonomous-fill-reconciler.test.ts`
   - `pnpm --filter web test lib/trading/__tests__/fill-engine.test.ts`
   - `pnpm --filter web type-check`
