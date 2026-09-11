# Todo: Deferred Protective-Stop Placement

> Source of truth: `tasks/deferred-stop-plan.md`. Goal: stop placing protective stops intra-bar against the entry fill. Anchor the stop to the entry bar's close price instead, preserving the planned risk distance. Re-anchor the observation window deadline to bar-1 close.

---

## Phase 1 — Schema and types

- [ ] **Task 1: Add `protectiveStopScheduledFor` and `entryBarClose` to `TradeEpisode`**
  - [ ] Add columns to `apps/web/prisma/schema.prisma`.
  - [ ] Generate migration `add_trade_episode_deferred_protection`.
  - [ ] Apply migration against the local DB.
  - [ ] Verification: `pnpm --filter web db:migrate` reports "Already in sync".

- [ ] **Task 2: Update `TradeEpisodeRecord` type in `trade-lifecycle.ts`**
  - [ ] Add the two new fields to the type.
  - [ ] Verification: `pnpm --filter web type-check` clean.

- [ ] **Task 3: Update `createOrLinkTradeEpisodeForPlan`**
  - [ ] Accept `protectiveStopScheduledFor` as a new optional input.
  - [ ] Persist it on episode creation and on episode update (only if provided).
  - [ ] Verification: existing tests still pass; new test asserts the field is persisted.

### Checkpoint A — Schema ready

- [ ] Migration applies cleanly.
- [ ] Type-check clean.
- [ ] `trade-lifecycle.test.ts` passing.

---

## Phase 2 — Reconciler defers the stop

- [ ] **Task 4: Reconciler defers stop placement on entry fill**
  - [ ] In `reconcileFill()` for `ENTRY` branch, compute `entryBarCloseAt = roundUpToBarBoundary(fill.filledAt, profile.observation.barIntervalMinutes)`.
  - [ ] Compute new `observationDeadline = entryBarCloseAt + profile.observation.windowBars × profile.observation.barIntervalMinutes × 60_000`.
  - [ ] Set `protectiveStopScheduledFor = entryBarCloseAt` on the trade episode.
  - [ ] Do NOT call `attachProtectionForEntryFill`. Consume risk reservation as today.
  - [ ] Verification: a new unit test asserts the reconciler sets the new fields and does not call `attachProtectionForEntryFill`.

- [ ] **Task 5: Update entry-fill journal event payload**
  - [ ] Include `protectiveStopScheduledFor` and new `observationDeadline` in the journal payload.
  - [ ] Verification: existing journal assertions in `autonomous-fill-reconciler.test.ts` still pass.

- [ ] **Task 6: Mark `attachProtectionForEntryFill` deprecated for autonomous path**
  - [ ] Add a JSDoc note that autonomous entries should not call this function.
  - [ ] Keep the function exported and working for any non-autonomous caller (defensive).
  - [ ] Update the existing test in `autonomous-paper-engine.test.ts` to confirm the function still works in isolation.

### Checkpoint B — Reconciler defers

- [ ] `autonomous-fill-reconciler.test.ts` updated and passing.
- [ ] `autonomous-paper-engine.test.ts` updated and passing.

---

## Phase 3 — Deferred-placement worker function

- [ ] **Task 7: New `deferred-protective-stop.ts` module**
  - [ ] Function `runDeferredProtectiveStopPlacement({ accountId?, now? })`.
  - [ ] Query trade episodes with `status = OPEN`, `protectiveStopScheduledFor <= now`, no live stop order.
  - [ ] Fetch the entry bar close price via `marketDataService.getBars(symbol, "5m", "1d")` and locate the bar at `fill.filledAt`.
  - [ ] Compute `stopPrice = entry_bar_close - planned_risk_distance`, normalize to tick.
  - [ ] Fallback: if bar unavailable, use the planned `protectiveStop.stopPrice` and journal a fallback event.
  - [ ] Create the stop order via the same `createPaperOrder` path.
  - [ ] Journal `ORDER_SUBMITTED` for the new protective stop.
  - [ ] Verification: unit tests cover happy path, missing bars fallback, idempotent re-run.

- [ ] **Task 8: Stable `clientOrderId = "protective-stop-deferred:{planId}"`**
  - [ ] Re-runs are no-ops via `Order.upsert`.
  - [ ] Verification: idempotent re-run test.

- [ ] **Task 9: Wire into `startOrderMonitor()`**
  - [ ] Call `runDeferredProtectiveStopPlacement({ accountId })` on every poll, alongside `runObservationWindowSweep`.
  - [ ] Verification: existing `order-monitor.test.ts` updated to mock the new function.

### Checkpoint C — Deferred placement runs

- [ ] New `__tests__/deferred-protective-stop.test.ts` passing.
- [ ] `order-monitor.test.ts` updated and passing.

---

## Phase 4 — Test updates

- [ ] **Task 10: Update `autonomous-fill-reconciler.test.ts`**
  - [ ] The "attributes an entry fill, attaches stop and target protection" test must change to "attributes an entry fill, defers protective stop to entry bar close".
  - [ ] Add a new test: "does not mark an entry fill attributed when deferred-placement setup fails" (analogous to existing "protection attachment fails" test).
  - [ ] Verification: test file passing.

- [ ] **Task 11: Update `autonomous-paper-engine.test.ts`**
  - [ ] The "attaches only the protective stop" test should be reframed as a non-autonomous call site test (or moved to a different file). The function itself is unchanged.
  - [ ] The "logs STOP_PROTECTION_INTERRUPTED" test still passes (this behavior is for the legacy immediate-stop path, which the function still implements for non-autonomous callers).
  - [ ] Verification: test file passing.

- [ ] **Task 12: New `deferred-protective-stop.test.ts`**
  - [ ] Coverage: bar close computation, stop placement, missing-bars fallback, idempotent re-run, journal events.

### Checkpoint D — All tests pass

- [ ] `pnpm --filter web test` exits 0.
- [ ] `pnpm --filter web type-check` exits 0.

---

## Phase 5 — Documentation

- [ ] **Task 13: Runbook note**
  - [ ] Add a section to `apps/web/docs/runbooks/trading-engine-operations.md` (or create the file if it doesn't exist) explaining the new deferred-stop semantics.
  - [ ] Cross-link to `tasks/deferred-stop-plan.md`.

- [ ] **Task 14: Full verification**
  - [ ] `pnpm --filter web test` exits 0.
  - [ ] `pnpm --filter web type-check` exits 0.
  - [ ] No `.skip`-ed tests.

### Checkpoint E — Ready for review

- [ ] All tests pass.
- [ ] Build succeeds.
- [ ] Documentation updated.
- [ ] Plan and todo files committed.

---

## Verification commands (run from `paper-trading/`)

```powershell
pnpm --filter web db:migrate
pnpm --filter web test lib/trading-engine/__tests__/deferred-protective-stop.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-fill-reconciler.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts
pnpm --filter web test lib/trading-engine/__tests__/trade-lifecycle.test.ts
pnpm --filter web test lib/trading/__tests__/order-monitor.test.ts
pnpm --filter web test
pnpm --filter web type-check
```
