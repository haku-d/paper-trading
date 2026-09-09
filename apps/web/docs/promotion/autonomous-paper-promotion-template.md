# Autonomous Paper Promotion Report Template

> This template is for autonomous **paper** promotion only. Autonomous live trading remains deferred and requires a separate interlock, design, review, and signed promotion process.

## Summary

- Profile version:
- Strategy version:
- Dataset/report URI:
- Generated at:
- Requested by:
- Reviewed by:
- Decision: `BLOCKED` / `APPROVED`

## Local evaluation

Prepare a JSON evidence file matching `PromotionEvidenceSchema`. You can automatically generate the metric portions of this file by querying the database:

```sh
pnpm --dir apps/web promotion:gather <accountId> <profileVersionId> <strategyVersionId> --out docs/promotion/evidence.json
```

Then evaluate the evidence locally:

```sh
pnpm --dir apps/web promotion:evaluate docs/promotion/evidence.json --out docs/promotion/autonomous-paper-promotion-report.md
```

The included `blocked-promotion-evidence.example.json` is intentionally blocked placeholder evidence. Replace every placeholder and attach real evidence before requesting approval. The evaluate command renders the same report shape as `POST /api/v1/engine/promotions/evaluate`, exits non-zero while any gate is blocked, and does not persist evidence or enable autonomous execution.

## Required evidence

| Gate | Required | Measured | Pass? | Evidence link |
|---|---:|---:|---:|---|
| Replay gate | Passed | | | |
| Complete live-shadow sessions | ≥ 10 | | | |
| Paper-advisory gate | Passed | | | |
| Autonomous-paper approval | Explicit yes | | | |
| Paper sessions | ≥ 30 | | | |
| Closed paper trades | ≥ 100 | | | |
| Out-of-sample expectancy after costs | > 0 | | | |
| Profit factor | > 1.2 | | | |
| Max drawdown | Within policy | | | |
| Unresolved execution/risk/reconciliation incidents | 0 | | | |
| Human-signed promotion report | Signed | | | |

## Replay gate

- Backtest run id(s):
- Dataset version:
- Engine version:
- Random seed:
- No-lookahead checks passed:
- Survivorship corruption checks passed:
- Modeled costs included: spread, fees, latency, slippage, partial fills

## Live-shadow sessions

List at least 10 complete live-shadow sessions.

| Session date | Universe version | Signals | Quality pass | Rejections | Incidents | Notes |
|---|---|---:|---:|---:|---:|---|

## Paper-advisory gate

- Advisory-only period:
- Number of advisory recommendations:
- Operator-reviewed rejects:
- Operator-reviewed accepts:
- Any manual overrides:

## Autonomous-paper period

List at least 30 paper sessions and 100 closed paper trades.

| Session date | Closed trades | P&L | R total | Max intraday drawdown | Incidents | Notes |
|---|---:|---:|---:|---:|---:|---|

## Performance summary

- Closed trades:
- Win rate:
- Average R:
- Expectancy after costs:
- Profit factor:
- Max drawdown:
- Exposure:
- Benchmark return:
- Slippage vs model:

## Incident summary

There must be zero unresolved incidents before approval.

| Incident id | Type | Severity | Opened | Resolved | Resolution notes |
|---|---|---|---|---|---|

## Human approval

I confirm the above evidence is complete, reviewed, and sufficient for autonomous paper promotion. I also confirm this does not approve autonomous live trading.

- Signed by:
- Role:
- Signed at:
- Approval scope:

## Rollback plan

Trigger immediate rollback to shadow/advisory mode if any of the following occur:

- Any unprotected filled position beyond tolerance.
- Duplicate execution effect.
- Daily loss or drawdown breach.
- Stale engine heartbeat for more than two expected cycles.
- Broker/provider divergence that cannot be reconciled immediately.
- New unresolved execution/risk/reconciliation incident.

Rollback steps:

1. Disable autonomous-paper feature flag.
2. Pause engine entries from `/engine`.
3. Preserve and verify protective exits.
4. Run reconciliation jobs.
5. File incident and attach telemetry correlation IDs.
6. Resume only after human review.
