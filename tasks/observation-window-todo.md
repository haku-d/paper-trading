# Todo: Observation-Window Exit + Forward-Performance Analytics

> Source of truth: `tasks/observation-window-plan.md`. Ship (a) the forward-performance analytics and (b) the fixed-N-bar observation-window exit together. Defer (c) the dynamic continuation gate until the baseline is measured.

---

## Phase 1 — Forward-performance analytics (slice a)

- [ ] **Task 1: Define `ForwardPerformanceTable` Zod schema and types**
  - [ ] Add the schema in `apps/web/lib/trading-engine/forward-performance.ts` (or extend `pipeline-contracts.ts`).
  - [ ] One row per horizon (`{ horizonBars, avgReturn, winRate, mae, mfe, tradeCount }`).
  - [ ] Each metric is a decimal-string (matching `Decimal` serialization conventions used elsewhere).
  - [ ] `tradeCount` is `int >= 0`; if zero, the metric fields are `"0.0000"` and the row is still present.
  - [ ] Verification: schema round-trips through `safeParse` in a one-line test.

- [ ] **Task 2: Implement `sweepForwardPerformance({ signals, barsBySymbol, horizons })`**
  - [ ] Pure function, no Prisma.
  - [ ] For each signal: locate the entry bar (bar whose `time >= signal.barTime` is the next available bar in `barsBySymbol[signal.symbol]`).
  - [ ] For each horizon `h` in `horizons`: from the entry bar, look forward `h` bars. Compute close-to-close return relative to the entry close.
  - [ ] Track MAE (min low from entry bar through the horizon bar, minus entry close) and MFE (max high minus entry close).
  - [ ] Skip the row if the horizon bar is not present (mark `tradeCount: 0` for that horizon).
  - [ ] Verification: `pnpm --filter web test lib/trading-engine/__tests__/forward-performance.test.ts` covers missing bars, exact hit, past-data clamp, and mixed winners/losers.

- [ ] **Task 3: Compute per-horizon aggregate metrics**
  - [ ] Average return = sum / count, `toDecimalPlaces(4)`.
  - [ ] Win rate = `wins / count`, `toDecimalPlaces(4)`.
  - [ ] MAE aggregate = mean of per-trade MAE values; same for MFE.
  - [ ] Verification: covered by Task 2 tests with a known fixture.

- [ ] **Task 4: Unit tests for `sweepForwardPerformance`**
  - [ ] Missing bar coverage returns zero-count row.
  - [ ] Exact horizon hit returns the expected return/MAE/MFE.
  - [ ] Horizon past available data clamps to the last bar.
  - [ ] Mixed winners/losers average correctly.
  - [ ] MAE is negative or zero; MFE is positive or zero.
  - [ ] Empty signal list returns zero-count rows for every horizon.
  - [ ] Verification: `pnpm --filter web test lib/trading-engine/__tests__/forward-performance.test.ts` passes.

### Checkpoint A — Forward-performance table computes correctly

- [ ] Tests pass.
- [ ] Output schema validates against the new Zod contract.

---

## Phase 2 — Profile parameter for window length

- [ ] **Task 5: Add `observationWindowBars` and `barIntervalMinutes` to the profile**
  - [ ] Add a new `observation` block on `TradingProfileSnapshotSchema` containing:
    - `observationWindowBars: z.number().int().positive()` (default 3)
    - `barIntervalMinutes: z.number().int().positive()` (default 5)
  - [ ] Add a refinement: `observationWindowBars * barIntervalMinutes <= 240` to keep the window inside an intraday session.
  - [ ] Verification: profile schema parses both with and without the new block.

- [ ] **Task 6: Set defaults in `DEFAULT_TRADING_PROFILE`**
  - [ ] `observation: { observationWindowBars: 3, barIntervalMinutes: 5 }`.
  - [ ] Verification: existing tests using `DEFAULT_TRADING_PROFILE` continue to pass.

- [ ] **Task 7: Update `buildDeterministicTradePlan` to emit `observationDeadline`**
  - [ ] Add `observationDeadline: z.string().datetime()` to `TradePlanContractSchema`.
  - [ ] Compute `observationDeadline = entryFillAsOf + observationWindowBars × barIntervalMinutes × 60_000 ms` where `entryFillAsOf = new Date(snapshot.asOf)` (matches the bar that just triggered).
  - [ ] Bump `PLAN_CONTRACT_VERSION` to `plan-boundary.v2` and ensure backward-compat parsing if needed (use `union` of v1 and v2 if any persisted plans must still be readable).
  - [ ] Verification: existing trade-planning tests pass with the new field present; new test asserts `observationDeadline` equals `asOf + 15 minutes` for the default profile.

- [ ] **Task 8: Unit tests for the profile field and deadline computation**
  - [ ] `observationWindowBars: 2` produces a 10-minute deadline.
  - [ ] `barIntervalMinutes: 1` produces a 3-minute deadline with default window.
  - [ ] Profile rejects `observationWindowBars: 0`.
  - [ ] Verification: `pnpm --filter web test lib/trading-engine/__tests__/trade-planning.test.ts` passes.

### Checkpoint B — Profile parameter round-trips through plan

- [ ] Profile schema validates with the new fields.
- [ ] Trade plan carries an `observationDeadline` derived from the profile.

---

## Phase 3 — Engine — observation-window exit (slice b)

- [ ] **Task 9: Persist `observationDeadline` on `TradeEpisode`**
  - [ ] Schema: add `observationDeadline DateTime?` on `TradeEpisode` in `apps/web/prisma/schema.prisma`.
  - [ ] Generate migration `add_trade_episode_observation_deadline`.
  - [ ] Update `TradeEpisodeRecord` type in `apps/web/lib/trading-engine/trade-lifecycle.ts`.
  - [ ] Pass `observationDeadline` into `createOrLinkTradeEpisodeForPlan()`.
  - [ ] Verification: migration applies cleanly; `pnpm --filter web db:push` succeeds; existing trade-lifecycle tests pass.

- [ ] **Task 10: Skip target order creation in `attachProtectionForEntryFill`**
  - [ ] Remove the `targetOrder = await createPaperOrder(...)` call.
  - [ ] Keep the `TARGET` leg linked with `orderId: null` so downstream UI and backtests see the role.
  - [ ] Update `attachProtectionForEntryFill` to return `{ protectiveStopOrderId, targetOrderId: null, unprotectedQty }`.
  - [ ] Update `autonomous-paper-engine.test.ts` to assert `targetOrderId: null`.
  - [ ] Update `autonomous-fill-reconciler.test.ts` if it asserts target order creation.
  - [ ] Verification: targeted tests pass; the existing "attaches stop and target protection after an entry fill" test is renamed to reflect stop-only attachment.

- [ ] **Task 11: Add `exitTradeEpisode` to `trade-lifecycle.ts`**
  - [ ] New function: `exitTradeEpisode({ tradeId, exitReason, now? })`.
  - [ ] Cancels any open protective stop order.
  - [ ] Sets `TradeEpisode.status = 'CLOSED'`, `closedAt = now`, `exitReason`.
  - [ ] Sets `TradePlanRecord.status = 'COMPLETED'` if still active.
  - [ ] Returns `{ closed, canceledOrderIds }`.
  - [ ] Verification: new test in `trade-lifecycle.test.ts` covers clean exit, idempotency, and stop cancellation.

- [ ] **Task 12: Add `runObservationWindowSweep` worker function**
  - [ ] New file `apps/web/lib/trading-engine/observation-window.ts`.
  - [ ] Function signature: `runObservationWindowSweep({ accountId?, now? })`.
  - [ ] Queries `TradeEpisode` for `status = 'OPEN'` and `observationDeadline <= now`.
  - [ ] For each, calls `exitTradeEpisode` with `exitReason: 'window_expired'`.
  - [ ] Returns `{ sweptCount, tradeIds }`.
  - [ ] Verification: unit test with mocked Prisma covering both pass-through (no trades past deadline) and force-close (trade past deadline).

- [ ] **Task 13: Wire the sweep into `startOrderMonitor`**
  - [ ] In `apps/web/lib/trading/order-monitor.ts`, add `await runObservationWindowSweep({ accountId })` after the existing `reconcileAutonomousPaperFills` call.
  - [ ] Add a heartbeat log for swept count when non-zero.
  - [ ] Verification: existing order-monitor tests (if any) continue to pass; manual worker run logs the new call.

- [ ] **Task 14: Add `WINDOW_EXPIRED` exit reason support**
  - [ ] Confirm `journalTradeCompleted` and dashboard trade listing accept `"window_expired"` as an exit reason (they already accept any string).
  - [ ] Verification: existing journal and dashboard tests pass without changes; add a small unit test asserting the reason is preserved through `closeAutonomousPaperTrade` and `exitTradeEpisode`.

### Checkpoint C — Live engine observes the window and force-closes at the deadline

- [ ] Entry fill attaches only the protective stop and records `observationDeadline`.
- [ ] No target order is submitted at entry fill.
- [ ] On deadline, the trade closes with exit reason `"window_expired"`.
- [ ] Idempotency: repeated sweeps do not double-close a trade.

---

## Phase 4 — Backtester integration

- [ ] **Task 15: Extend `ReplayBacktestResult` with `forwardPerformance`**
  - [ ] Add `forwardPerformance: ForwardPerformanceTable` to `ReplayBacktestResult`.
  - [ ] Verification: type-check passes; existing backtest tests still construct valid inputs.

- [ ] **Task 16: Sweep forward performance in `runReplayBacktest`**
  - [ ] After computing `trades`, derive `barsBySymbol` from the input sessions (each session carries intraday bars for its symbol).
  - [ ] Call `sweepForwardPerformance({ signals, barsBySymbol, horizons: [1, 2, 3, 4, 6, 9, 12] })`.
  - [ ] Attach the table to the result.
  - [ ] Verification: backtest test fixture produces a non-zero row at the +3 horizon for the canonical SHOP.TO test signal.

- [ ] **Task 17: Persist the forward-performance table as `engineMetric` rows**
  - [ ] In `persistBacktestRun`, add `engineMetric.createMany` rows for each horizon: `{ scope: "BACKTEST", scopeId, name: \`forward_return_${h}bars\`, value: avgReturn, unit: "pct" }` and similarly for `forward_winrate_${h}bars`, `forward_mae_${h}bars`, `forward_mfe_${h}bars`.
  - [ ] Verification: `persistBacktestRun` test asserts the new `engineMetric.createMany` calls.

- [ ] **Task 18: Integration test for the full backtest pipeline**
  - [ ] Extend the SHOP.TO fixture to include 15 intraday bars after the entry bar.
  - [ ] Assert `forwardPerformance.rows` contains one row per horizon with `tradeCount === 1`.
  - [ ] Assert MAE is ≤ 0 and MFE is ≥ 0.
  - [ ] Verification: `pnpm --filter web test lib/trading-engine/__tests__/backtesting.test.ts` passes.

### Checkpoint D — Replay backtest produces a forward-performance table

- [ ] Replay result carries `forwardPerformance`.
- [ ] Persisted metrics include per-horizon `forward_*` rows.
- [ ] Integration test passes.

---

## Phase 5 — Documentation and rollout

- [ ] **Task 19: Document the change**
  - [ ] Add a short section to `apps/web/docs/api.md` (if it covers the trading engine) explaining the new observation-window exit and forward-performance fields.
  - [ ] Cross-link `tasks/observation-window-plan.md` from `PHASE_6_PLAN.md` so the change history is discoverable.
  - [ ] Verification: docs render and links resolve.

- [ ] **Task 20: Full test suite**
  - [ ] `pnpm --filter web test` exits 0.
  - [ ] No test is `.skip`-ed.

- [ ] **Task 21: TypeScript build**
  - [ ] `pnpm --filter web type-check` exits 0.
  - [ ] `pnpm --filter web build` exits 0.

### Checkpoint E — Ready for review

- [ ] All tests pass.
- [ ] Build succeeds.
- [ ] Documentation updated.
- [ ] Plan and todo files committed.

---

## Verification commands (run from `paper-trading/`)

```powershell
pnpm --filter web test lib/trading-engine/__tests__/forward-performance.test.ts
pnpm --filter web test lib/trading-engine/__tests__/trade-planning.test.ts
pnpm --filter web test lib/trading-engine/__tests__/trade-lifecycle.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-fill-reconciler.test.ts
pnpm --filter web test lib/trading-engine/__tests__/backtesting.test.ts
pnpm --filter web test
pnpm --filter web type-check
pnpm --filter web build
```
