# Trading Engine V2 — Profile, routing and lifecycle results

## Scope and safety

This increment repairs the account-backed execution path after the historical replay correctness work. No profile was activated, no deployment or real database mutation occurred, no commits were created, and no thresholds were loosened. Historical profiles and replay archives are preserved. The ATR eligibility floor remains **0.35 percentage points** and the baseline exit policy is **fixed 2R**.

**Evidence level:** deterministic integration tests using real trading modules and stateful mocked persistence. These are not isolated PostgreSQL sandbox tests and do not prove database constraints, lock contention, transaction isolation, or deployed-worker behavior.

## Repairs

| Boundary | Change |
|---|---|
| Profile repository/API | Preserve the runtime v1/v2 schema union through reads, drafts and activation validation. Validate raw v2 payloads strictly rather than default-merging them into another policy. Unsupported/mismatched schemas reject before activation writes. |
| Scheduled routing | Default scanner uses the dispatcher; each sweep pins one resolved profile. Dispatcher honors a supplied pinned record and forwards it to the chosen runner. Global flag and v2 schema are both required for v2 entries; explicit `useV2Strategy: false` remains the v1 override. |
| Profile ownership/identity | Validate user/account scope and profile/version/snapshot identity before consuming pinned records. A pinned version need not remain active during a sweep. |
| Risk/shared contracts | Shared market, liquidity, quality, risk, planning, persistence and daily-loss boundaries accept the runtime union. V2 risk budget is the minimum of percentage budget and absolute CAD risk cap; v1 behavior is preserved. |
| Authoritative bracket | Derive one structural, tick-quantized v2 bracket for quality, risk and planning. Remove arbitrary runner −3%/+4% fallbacks; missing required structure explicitly rejects. Do not inflate a fixed-2R target to pass a higher R:R requirement. |
| Metadata | Supply required planning strategy identity and persist actual strategy, regime, gap band, exit model and supported lifecycle metadata. |
| Rejection journal | Use a deterministic SHA-256 primary key with the actual `RejectedTrigger.id` selector. The schema has no `idempotencyKey` column or compound unique key. Preserve the logical idempotency key returned by the service; no migration needed. |
| Serial retries/capacity | Recover committed entries before reservation/replanning. Reject terminal or mismatched reservations; compensate only new uncommitted reservations. Preserve risk on ambiguous commit outcomes. Changed-price retries must not release backing capacity or create a second plan. |
| Atomic lifecycle | Persist entry plan/order/episode/legs/activation together; persist exit order/leg together; persist protective-stop creation/resizing/linkage together. Link failure rolls back new executable order creation instead of leaving an orphan. |
| Competing exits | Lock the trade row and recheck trade status, position and pending exit linkage inside the transaction. A competing marker reuses the pending exit without replacing its leg. Real lock behavior remains untested. |
| Exit-first behavior | V2 processes actionable completed-bar exits before entry feature readiness, schema/entry flag and eligibility gates. Developing bars are excluded before detection. V1 retains exit-first behavior when a v2 profile blocks v1 entries. |
| Audit failure | Post-creation entry/exit audit failures are reported without falsely returning a retryable failure after order side effects. |

## Deterministic lifecycle evidence

`apps/web/lib/trading-engine/__tests__/v2-sandbox-lifecycle.test.ts` contains **7 passing tests**. Market responses, the actionable marker and storage are boundary doubles; the executor is not mocked to return success.

Frozen fixture: BTE.TO, supportive regime, ATR above 0.35%, CAD 10,000 sandbox account, entry CAD 10.10, structural stop CAD 9.90, target CAD 10.50. The resulting approved quantity is 75, planned risk CAD 15 and buying power CAD 757.50.

The full runner test verifies:

1. Real scoring, regime, quality, risk, reservation and planner create an entry with v2 attribution.
2. A serial retry reuses plan/order/reservation/trade IDs and does not duplicate capacity.
3. A 10.10 buy limit remains unfilled at an ask of 10.105; it fills only after the mocked market becomes marketable.
4. Actual fill processing creates position/fill attribution, consumes reservation and attaches linked stop protection.
5. An out signal goes through the **v2 runner**, creates an exit, fills, closes the episode, cancels protection and releases risk once.
6. Repeated fill/reconciliation work creates no duplicate accounting.
7. Consecutive-loss lock rejection is persisted once across retries; post-entry audit failure preserves created rows.

Additional engine tests cover first-attempt planning rejection cleanup, changed-price retries, terminal reservation reuse, transaction/linkage rollback, ambiguous commit recovery and competing exit marker rechecks. These tests simulate transactions and serialization; they do not establish real database concurrency correctness.

## Validation

Final focused command: `pnpm exec vitest run` with 25 explicitly selected suites under `apps/web`:

- Engine/lifecycle/reservations, v2 integration/diagnostics, v1 runner and dispatcher routing.
- Profile schema/resolver/identity/repository and profile PUT/activation API.
- Scanner and scheduler.
- Market snapshot, daily liquidity and daily-loss monitor.
- ATR features, bracket arithmetic, frozen BTO replay prefix, day replay, momentum score and trade planning.

**Result: 25 suites, 557 tests passed.**

Separately, `pnpm exec vitest run lib/trading-engine/__tests__/rejected-trigger-journal.test.ts` yielded **27 passed, 2 failed**. The two unchanged failures are `computeRejectedTriggerOutcome` expectations at lines 109 and 122, not the repaired persistence contract. They remain open; rejection outcome research should not be treated as fully validated.

`pnpm exec tsc --noEmit --pretty false` failed on project-wide errors, including typed test mocks, incomplete historical fixtures and runner CLI type assumptions. Affected-file diagnostics for the revised engine/runner and shared boundaries were checked separately. `git diff --check` passed for code changes. The build was deliberately not run: its script performs migrations and seeds.

## What this does not change

Historical replay still legitimately produced zero trades in the frozen October 7 corpus: candidates were below the unchanged ATR floor, hostile, or regime-unready. See `tasks/Trading_Engine_V2_Correctness_Results.md`. A synthetic eligible fixture proves execution capability, not that historical rejected candidates should trade and not strategy profitability.

## Remaining acceptance and next step

- Run an explicitly isolated PostgreSQL sandbox with real schema constraints and transaction rollback tests; test parallel entry reservations, competing exits and retry/commit ambiguity.
- Define reconciliation for any historical orphan orders. Atomic linkage prevents new orphan creation through these paths; it is not a retrospective repair.
- Complete remaining snapshot/corporate-data readiness and elevated-gap/profile-field acceptance from the implementation plan.
- Resolve or independently baseline broader existing test/type-check failures before a release decision.
- Only with explicit authorization, activate a coherent sandbox successor profile, verify deployed scheduler routing and observe natural sessions with exit handling retained during entry halts.

At this increment, the implementation plan's real-sandbox lifecycle/concurrency checklist remained **unchecked** until database/runtime evidence existed.

## Subsequent PostgreSQL verification

The next increment verified the full lifecycle, same-candidate entry concurrency, competing exits, real constraints and rollback against a disposable PostgreSQL 16 server. See `tasks/Trading_Engine_V2_Postgres_Results.md` for the six passing tests and reproduction runner. Aggregate cap enforcement for distinct concurrent candidates remains a release blocker; migration parity and deployed-session evidence remain outstanding.
