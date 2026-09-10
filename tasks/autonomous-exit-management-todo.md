# Todo: Autonomous Paper Exit Management

> Source of truth: `tasks/autonomous-exit-management-plan.md`. Goal: after an autonomous entry fill, submit both protective stop and take-profit target orders, then let OCO lifecycle close the trade safely.

## Phase 1 — Confirm lifecycle invariants

- [x] **Task 1: Audit OCO and trade-leg invariants for target exits**
  - [x] Confirm `createOrLinkTradeEpisodeForPlan()` links `targetOrderId` with role `TARGET` idempotently.
  - [x] Confirm `prepareOcoExitFill()` blocks/cancels sibling exits when one exit fills.
  - [x] Confirm `closeAutonomousPaperTrade()` supports `exitReason: "target"` and releases consumed risk.
  - [x] Confirm `fillEngine.processPendingOrders()` respects target `SELL LIMIT` semantics after the limit-fill fix.
  - [x] Verification: read relevant tests in `trade-lifecycle.test.ts`, `autonomous-fill-reconciler.test.ts`, and `fill-engine.test.ts`.

- [x] **Task 2: Add failing target-attachment tests**
  - [x] Update `autonomous-paper-engine.test.ts` stop-only test to expect both stop and target orders.
  - [x] Assert `targetOrderId` is returned instead of `null`.
  - [x] Assert `order.upsert` creates target as `SELL LIMIT` with planned target price and filled-entry quantity.
  - [x] Assert `createOrLinkTradeEpisodeForPlan()` receives both `protectiveStopOrderId` and `targetOrderId`.
  - [x] Verification: `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts` fails before implementation for the expected reason.

## Phase 2 — Implement complete bracket attachment

- [x] **Task 3: Create target take-profit order after entry fill**
  - [x] Modify `attachProtectionForEntryFill()` in `apps/web/lib/trading-engine/autonomous-paper-engine.ts`.
  - [x] Compute target quantity from filled entry quantity and current active target quantity.
  - [x] Use `createPaperOrder()` with `input.target.idempotencyKey` and `reservedQty`.
  - [x] Return the created/upserted target order ID.
  - [x] Verification: updated autonomous paper engine tests pass.

- [x] **Task 4: Link and journal target order submission**
  - [x] Pass `targetOrderId` into `createOrLinkTradeEpisodeForPlan()`.
  - [x] Emit `journalOrderEvent()` for target submission with role/order payload.
  - [x] Keep protective stop journal behavior unchanged.
  - [x] Verification: test journal events for both stop and target submissions.

- [x] **Task 5: Handle partial entry fills idempotently**
  - [x] Ensure stop needed quantity and target needed quantity each converge to filled entry quantity.
  - [x] Ensure repeated reconciliation with existing active exit legs does not increase quantity unnecessarily.
  - [x] Ensure cumulative quantity never exceeds entry filled quantity.
  - [x] Verification: add/update resize test in `autonomous-paper-engine.test.ts`.

### Checkpoint A — Bracket orders created safely

- [x] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
- [x] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-fill-reconciler.test.ts`
- [x] `pnpm --filter web type-check`
- [x] Entry-fill reconciliation creates stop and target orders idempotently.

## Phase 3 — Verify target execution and OCO closure

- [ ] **Task 6: Add target-fill OCO regression tests**
  - [ ] Add or strengthen test proving a target fill closes the trade with `exitReason: "target"`.
  - [ ] Assert risk reservation release occurs once.
  - [ ] Assert sibling stop is canceled or prevented from filling after target close.
  - [ ] Verification: `pnpm --filter web test lib/trading-engine/__tests__/autonomous-fill-reconciler.test.ts lib/trading-engine/__tests__/trade-lifecycle.test.ts`.

- [ ] **Task 7: Verify order blotter visibility**
  - [ ] Confirm the order API returns target `SELL LIMIT` orders for recent/open orders.
  - [ ] If available in data model, surface order leg role so users can distinguish `Take profit` from ordinary `SELL LIMIT`.
  - [ ] Keep UI changes minimal unless the API already exposes leg role.
  - [ ] Verification: focused component/API tests if existing; otherwise manual dashboard check.

- [ ] **Task 8: Add operational guardrails for missing exit protection**
  - [ ] Add journal/log signal when a filled autonomous entry has stop but no target after reconciliation.
  - [ ] Add journal/log signal when exit quantities differ from filled entry quantity.
  - [ ] Decide whether missing target should warn, retry, or pause entries.
  - [ ] Verification: unit test any new guard helper or journal branch.

### Checkpoint B — End-to-end managed trade lifecycle

- [ ] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts`
- [ ] `pnpm --filter web test lib/trading-engine/__tests__/autonomous-fill-reconciler.test.ts`
- [ ] `pnpm --filter web test lib/trading-engine/__tests__/trade-lifecycle.test.ts`
- [ ] `pnpm --filter web test lib/trading/__tests__/fill-engine.test.ts`
- [ ] `pnpm --filter web type-check`
- [ ] Manual check: autonomous paper entry fill shows both a protective `SELL STOP` and a take-profit `SELL LIMIT` in recent/open orders.
