# Trading Engine V2 — Locked capacity enforcement

## Outcome

Closed the identified distinct-candidate reservation race for the tested autonomous entry paths. New reservations now validate their persisted approval and re-evaluate current capacity under the account row lock, before inserting capacity or updating counters.

**Final validation:**

- `pnpm exec tsx scripts/test-v2-postgres.ts`: **31 passed across two suites** — 30 PostgreSQL-backed tests and one pure URL-guard test.
- Focused regression run: **664 passed across 27 suites** (engine, reservation, journal, profile/API, routing, market/quality boundaries and replay arithmetic).
- Changed-file diagnostics and `git diff --check`: clean.
- Owned cluster directories: none remaining; loopback test port 55439 closed.

No application database access, profile activation, deployment, threshold tuning or commits. The ATR floor stays **0.35%** and the baseline stays **fixed 2R**.

## Implementation

### Capacity is checked inside the critical section

`risk-reservations.ts` acquires `Account FOR UPDATE` and loads:

- The persisted `RiskDecisionRecord` and schema-valid original `RiskEvaluationInput` with its pinned profile.
- Current account cash and account-level cash reservations.
- Current positions.
- Every account ACTIVE/CONSUMED reservation, including other sessions and elapsed approval TTLs.
- Linked ENTRY order fill quantities for separating filled position exposure from unfilled pending exposure.

The gate checks record/account/user/symbol/profile/policy identity, approved quantities/amounts and expiry. Missing or mismatched context rejects **new** reservations rather than substituting defaults. Identity-checked unexpired ACTIVE retries retain the existing idempotent behavior.

Canonical risk evaluation accepts a fixed approved quantity for this recheck. Losing capacity causes a specific rejection—not a silently smaller order or a rewrite of the persisted upstream approval. Checks include percentage/absolute per-trade risk, aggregate open risk, position/pending slots, cash, gross exposure, symbol exposure and sector exposure.

An upstream approval can therefore remain recorded as APPROVE while the later reservation gate rejects execution. Its journal records the capacity rejection; approval alone is not evidence that a trade was created.

### Conservative accounting choices

- Charge pending cash/exposure proportional to unfilled quantity and filled exposure from current positions; do not count the same filled exposure twice.
- Retain full reservation risk and its occupied slot until release, including partial fills.
- Count outstanding reservations as trade/entry slots, not merely unique symbols.
- Charge unattributed holdings at full value as risk because no trustworthy stop context exists.
- Without persisted sector classification, use gross exposure as one shared conservative sector bucket. This can block otherwise diversified portfolios; it is not sector-aware allocation.
- Value holdings as `quantity × (currentPrice ?? averageCost)`, not a cached `marketValue` belonging to an older quantity. This is quantity-consistent valuation, not a proof of fresh market prices.

### Expiry cannot free backing capacity for a live order

Expiry now locks the account and reloads entry linkage. Executable orders, positive filled quantities awaiting reconciliation and ambiguous linked state retain capacity. Only conclusively unlinked allocations or zero-filled terminal canceled/rejected/expired orders may expire.

Executable-entry creation takes the same account lock and rechecks reservation ACTIVE status and identity before writing the atomic plan/order/episode/legs. Expiry or release winning the race therefore prevents later creation of an unbacked order. Explicit release also uses the account lock.

### Cash ledgers no longer claim nonexistent backing

New autonomous BUY orders use local `reservedCash = 0`; their pending allocation is represented by the risk-reservation ledger. The capacity gate deducts `Account.reservedCash` and pending reservation cash separately. It does not assume that an order's positive local metadata was actually funded on the account.

Consequently, fills of newly created autonomous orders no longer decrement unrelated account cash holds through a fabricated order-local reservation. Manual/paid paths were not changed. Historical autonomous orders with positive but unfunded local cash metadata need explicit reconciliation before activation; the new gate's safe arithmetic is not a retrospective settlement repair.

### Concurrent journal writes

The PostgreSQL tests reproduced an intermittent pre-entry journal unique-key failure for duplicate candidates. `recordEngineJournalEntry()` now retries the identical empty-update upsert once on genuine Prisma `P2002`, outside an interactive transaction. Non-unique errors and retry failures propagate. Unit tests assert bounded retry and identical arguments.

The older PostgreSQL reservation suite was updated to seed real schema-valid context with typed Prisma creates, and now includes missing-context rejection. The isolated runner executes both selected suites; it still does not run arbitrary PostgreSQL tests or application seeds.

## Real PostgreSQL coverage

The v2 suite now has 28 cases (27 database-backed plus one pure guard), and the reservation suite adds three database-backed cases.

- Original full lifecycle, same-candidate retries, competing exits, real constraints and injected rollback.
- Fourteen distinct-candidate contention cases: seven selected limits, with and without an existing filled position plus pending entry. Each pair individually passes the stale upstream snapshot; exactly one creates, and the other returns the selected capacity reason. Fixed quantities and resulting ledger state are asserted.
- Live executable entry after approval TTL: retained risk, cash and slot limits; original order still fills, consumes risk and gains linked protection.
- Mixed account cash holds and autonomous pending cash, including legacy unfunded order-local metadata.
- Unrelated cash holds remain unchanged through a new autonomous fill/exit/release.
- Real additional BUY leaving stale cached position value, followed by correct locked exposure rejection.
- Direct percentage-budget and nondefault absolute-cap rejections against persisted pinned context.
- Standalone duplicate reservation, invalid-context rejection and exactly-once kill-switch clearing.

A clean pre-fix distinct-candidate oversubscription run was not captured before parallel implementation landed; the tests demonstrate the final invariant, not a measured before/after failure count. The journal race was actually reproduced during development. One intermediate combined harness run timed out; the final combined run completed with all 31 tests passing. No failures were reclassified as successes or skipped to obtain that result.

## Remaining release evidence

This closes the specific reservation-time cap recheck blocker, not the entire trading-engine acceptance checklist.

Next priority: apply migration history to an isolated fresh database and compare it with the checked-in schema. Then exercise real partial-fill/concurrent-reconciliation and connection-loss cases before any deployment or profile activation.

Still unproven:

- Real concurrent partial-fill accounting, simultaneous fill/expiry/reconciliation scheduling and ambiguity after connection loss. Partial-fill calculations have unit coverage; this PG matrix is mainly full-fill oriented.
- Historical orphan and unfunded local-cash-order repair.
- Concurrent manual-order cash reservations alongside pending autonomous allocations; the mixed-reserve tests use existing account holds, not two concurrent order writers.
- Persisted price freshness and true sector classification.
- Migration/schema parity, deployed scheduler behavior and observed natural sandbox sessions.
- Broader pre-existing failures outside the selected regression slice, including the daily-loss fixture expectation and project-wide type-check errors. No production build was run because it performs migrations/seeds.

Relevant files: `risk-reservations.ts`, `risk-evaluation.ts`, `autonomous-paper-engine.ts`, `journal.ts`, their unit suites, the two PostgreSQL suites, `fixtures/v2-postgres-fixture.ts`, and `scripts/test-v2-postgres.ts` under `apps/web`.

## Subsequent migration-history verification

The next increment applied all 35 historical migrations to a fresh isolated PostgreSQL database, verified up-to-date status and an explicitly asserted no-op redeploy, and obtained Prisma diff exit 0. All 31 PostgreSQL-runner tests passed on the migrated schema. See `tasks/Trading_Engine_V2_Migration_Results.md`; populated existing-database upgrade safety and real concurrent partial fills remain unproven.
