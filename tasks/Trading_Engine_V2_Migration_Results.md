# Trading Engine V2 — Fresh migration-history parity

## Result

Applied the complete checked-in migration history to a fresh, isolated **PostgreSQL 16.12** database, verified migration status and redeploy behavior, compared the migrated database with the current Prisma schema, and ran the existing PostgreSQL verification suites.

| Check | Final result |
|---|---|
| Historical migration deployment | All **35** migrations applied successfully |
| `prisma migrate status` | Database schema up to date |
| Second `prisma migrate deploy` | Explicitly asserted **“No pending migrations to apply”** |
| Database-to-Prisma datamodel diff | **Exit code 0: no Prisma-supported schema drift** |
| Lifecycle/capacity/reservation verification | **31 passed across two suites**: 30 PostgreSQL-backed tests and one pure URL guard |
| Changed script diagnostics / whitespace | Clean |
| Cleanup | No owned cluster directories remain; loopback port 55439 closed |

No migration repair was necessary. Historical SQL, ordering and checksums were not changed. No Prisma schema or production trading logic changed in this increment.

## Reproduction

From `apps/web`:

```sh
pnpm exec tsx scripts/test-v2-postgres.ts --migrations
```

Requires PostgreSQL 16 binaries on PATH, or `PG_BIN` set to their directory.

`--migrations` selects the following sequence, entirely within the disposable cluster:

1. Fresh `initdb`, loopback-only PostgreSQL startup and test-database creation.
2. `prisma migrate deploy --schema prisma/schema.prisma`.
3. `prisma migrate status --schema prisma/schema.prisma`.
4. A second deploy, with its output checked for no pending migrations.
5. `prisma migrate diff --from-url <isolated URL> --to-schema-datamodel prisma/schema.prisma --exit-code`.
6. The two selected PostgreSQL suites.
7. Owned cluster shutdown and removal.

There is **no schema-push fallback in migration mode**: failed deployment/status/redeploy, diff exit 2, or failed tests cause failure. Without the flag, the runner retains the earlier disposable `db push --skip-generate` mode; that mode alone is not migration-history evidence.

Connection safety is unchanged: an occupied port is rejected, both database URLs are replaced, inherited libpq `PG*` connection settings are removed, and all mutations target only the newly initialized `trading_engine_v2_test` at `127.0.0.1:55439`. No application seed or production build was run.

Cleanup reporting was hardened: a missing log cannot replace the original verification failure, and simultaneous verification/cleanup failures preserve both errors. If shutdown cannot be confirmed, the owned directory is retained. Abrupt process interruption can still bypass normal `finally` cleanup; the next run refuses to reuse an occupied port.

## Provenance

Migration range: `20260522163553_init` through `20261004000000_v2_strategy_phase1`.

- Migration SQL file count: **35**.
- Migration content manifest SHA-256: `ffa519558b6b166ccc031c41ad020b49d277ab93dc7819f4be553bb45ba0b26d`.
- Prisma schema SHA-256: `0e20565137afc504bb6d60b2c7b417ef0dc57c008e20f4f2ba6d3aca5437f1c8`.

Manifest construction: sort migration SQL paths; concatenate each migration directory name as UTF-8, NUL, its raw `migration.sql` bytes, NUL; hash that stream. Schema hash uses raw file bytes. These identify the tested source, not the state of any existing application database.

## Historical audit and upgrade warning

Three apparently overlapping migrations are index-name repairs. Their source names correspond to PostgreSQL's 63-byte identifier truncation; the fresh migration replay confirmed they work in sequence. They were preserved.

**Existing-data warning:** `apps/web/prisma/migrations/20261002031355/migration.sql` unconditionally drops:

- `chart_signal_execution_leases`
- `chart_signal_sequence_records`

Both tables were created earlier in the history and are absent from the current Prisma schema. Create-then-drop is valid on the empty test database. On a populated database, applying that migration deletes those tables' data. Actual deployed migration status and table contents were not inspected. Review data retention, backup and writer compatibility before any existing-database upgrade.

The journal idempotency migration also includes a populated-row backfill. This fresh-database check does not exercise preservation/backfill correctness on existing data.

## Evidence limits and next step

This establishes **fresh-install migration replay and Prisma-supported end-state parity**, plus the tested account lifecycle/capacity behavior on that migrated schema. It does not establish full PostgreSQL-object equivalence, existing-database checksum compatibility, populated-upgrade safety, migration lock duration, or deployed-worker readiness. The installed generated Prisma client was used; no regeneration was needed for this run.

Next verification priority: real partial fills and concurrent fill reconciliation/expiry, including exactly-once accounting, protection resizing and risk release. Keep existing-data upgrade review, historical orphan/unfunded-order repair and natural sandbox observation separate acceptance items.

The earlier 664-test focused regression result remains historical evidence from the capacity increment; it was not rerun for this harness-only change. Broader known test/type-check failures remain outstanding.

No application database was accessed or mutated, no profile activated, no deployment or commits made, and no thresholds changed. The **0.35% ATR floor** and fixed-2R baseline remain intact.
