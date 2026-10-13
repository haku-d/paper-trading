# Trading Engine V2 — Isolated PostgreSQL verification

## Result

Verified the account-backed lifecycle against a newly initialized **PostgreSQL 16.12** cluster, using real Prisma persistence and production trading modules.

**Final database run: 6 passed — 5 PostgreSQL-backed tests plus 1 pure URL-guard test.** The implementation agent also reported four consecutive fresh-cluster passing runs before the final isolation-hardening run. Focused unit/mocked regression validation: **222 tests passed across 10 suites**.

This is stronger evidence than the earlier stateful storage fixture, but **not approval to activate**. Aggregate portfolio-cap enforcement for distinct concurrent candidates remains an identified release blocker.

## Isolation and reproduction

From `apps/web`:

```sh
pnpm exec tsx scripts/test-v2-postgres.ts
```

Requires PostgreSQL **16** binaries (`postgres`, `initdb`, `pg_ctl`, `createdb`) on PATH. Alternatively set `PG_BIN` to their installation directory.

The runner:

1. Refuses an occupied loopback port **55439** rather than connecting to an existing server.
2. Initializes a fresh cluster in an owned `.v2-postgres-*` temporary directory under `apps/web`.
3. Binds PostgreSQL to `127.0.0.1`, with a private socket directory. Local trust authentication is limited to this transient test cluster; no production credentials are used.
4. Creates only `trading_engine_v2_test`, replacing both `DATABASE_URL` and `DIRECT_URL` for child processes.
5. Removes inherited `PG*` connection/service/authentication options so libpq cannot redirect `createdb` via `PGHOSTADDR` or `PGSERVICE`.
6. Applies the checked-in Prisma schema with `prisma db push --skip-generate`; does not run the build, application seed, or migration-deployment scripts.
7. Runs only `v2-sandbox-lifecycle.postgres.test.ts` with explicit opt-in.
8. Stops and removes the owned cluster in `finally`. If shutdown cannot be confirmed, it retains the directory rather than deleting a potentially running server's data.

The test suite rejects any URL outside the exact loopback port/database/public-schema allowlist before importing the application Prisma singleton. Server database, port and PG16 identity are checked before seeding or installing failure triggers. Normal runs without opt-in execute the pure guard test and skip all database tests without connecting.

The final run deliberately inherited hostile connection settings:

```sh
PGHOSTADDR=192.0.2.1 PGSERVICE=must_not_be_used pnpm exec tsx scripts/test-v2-postgres.ts
```

It passed all six tests against the local disposable server. A subsequent check confirmed **no remaining owned cluster directories and port 55439 closed**. Abrupt process termination can bypass normal cleanup; retained owned clusters must be inspected and stopped explicitly, never confused with an application PostgreSQL server.

## Verified database behavior

| Test | Evidence |
|---|---|
| Full lifecycle | Real runner → risk/reservation/plan/order → marketability-dependent fill → linked protective stop → runner exit → closed episode → OCO protection cancellation → exactly-once risk release. Repeated fill/reconciliation does not duplicate accounting. |
| Same-candidate concurrent entries | Two parallel attempts persist one signal, quality, risk decision, reservation, plan, order and trade. Captured outcomes include one created entry and one explicit reservation-in-progress block; later serial retry recovers the original identities. |
| Competing exits | Concurrent distinct marker keys return the same executable exit with one intact emergency-exit leg; actual PostgreSQL locking serializes the recheck/create path. |
| Constraints | Real trade-role and order unique constraints reject duplicates; real trade/plan/order foreign keys reject nonexistent references. Failed inserts leave counts unchanged. |
| Transaction rollback | An account-scoped PostgreSQL trigger forces lifecycle-leg insertion to fail. Plan/order/episode/leg writes roll back together. Newly reserved risk is compensated, cash/risk counters return to baseline, and a second release is a no-op. |

Market/provider responses and actionable marker generation are offline seams. Persistence, Prisma transactions, scorer, quality, risk, planning, execution, fill processing and reconciliation are not mocked to succeed. Constraints and injected rollback errors intentionally appear as Prisma error output in the passing suite.

## Bugs exposed and repaired

- **Session-date Prisma boundary:** `consecutive-loss-monitor.ts` passed a date-only string into a `DateTime` filter. Real Prisma rejected it before entry evaluation. The monitor now uses a `Date` representing the Toronto session's calendar day at UTC midnight; unit coverage includes UTC/Toronto date rollover.
- **Concurrent decision upserts:** Prisma empty-update decision upserts can race as read/insert operations and return `P2002`. Engine decision persistence now retries the identical upsert once outside interactive transactions. Other errors and repeated failures still propagate. Deterministic unit tests cover the retry branch; parallel database tests do not force every run to encounter it.

Relevant files:

- `apps/web/scripts/test-v2-postgres.ts`
- `apps/web/lib/trading-engine/__tests__/v2-sandbox-lifecycle.postgres.test.ts`
- `apps/web/lib/trading-engine/__tests__/fixtures/v2-postgres-fixture.ts`
- `apps/web/lib/trading-engine/consecutive-loss-monitor.ts`
- `apps/web/lib/trading-engine/autonomous-paper-engine.ts`

## Limits and next priority

**Blocker identified at this increment (subsequently repaired; see below):** `reserveRiskForApprovedDecision()` locked the account but did not re-evaluate portfolio caps under that lock. Distinct candidates can be approved using the same pre-reservation portfolio snapshot. Duplicate-candidate safety does not prove aggregate open-risk, pending-capacity, gross/symbol/sector exposure or cash-cap safety.

Next increment should add an adversarial distinct-candidate PostgreSQL fixture, then enforce current capacity and configured limits inside the reservation critical section. Preserve percentage/absolute risk limits; reject excess capacity rather than loosening thresholds.

Other unproven areas:

- Applying the repository migration history to a fresh database and detecting migration/schema drift. This run used the current schema and existing generated client.
- Partial fills, concurrent fill reconciliation, connection-loss/ambiguous commit behavior and retrospective orphan recovery.
- Deployed scheduler behavior, natural sandbox sessions and strategy profitability.
- Broader existing test/type-check failures: the related broader run still has the unchanged daily-loss expectation failure in `risk-evaluation.test.ts`; project-wide type-checking remains unclean. Changed-file diagnostics and `git diff --check` passed.

No application database was accessed or mutated, no profile was activated, no strategy/risk threshold was changed, and no deployment or commit was made. The **0.35% ATR floor** and fixed-2R baseline remain intact.

## Subsequent locked-capacity increment

The reservation-time cap recheck blocker was repaired, with live-order expiry retention, consistent pending/account cash ledgers, quantity-based valuation and bounded journal race retries. The extended isolated runner passed **31 tests across two suites**; the broader focused regression passed **664 tests across 27 suites**. See `tasks/Trading_Engine_V2_Capacity_Results.md` for conservative accounting behavior, compatibility changes and remaining evidence. Migration parity, real concurrent partial fills, historical repair and deployed sessions remain outstanding.
