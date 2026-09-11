# Trading Engine Operations Runbook

This runbook supports the paper-only autonomous trading engine. The engine remains fail-closed: when state is stale, inconsistent, or paused, new entries must stop while protective exits remain allowed.

## On-call questions

1. Is the engine processing current market/session data?
2. Are any open positions missing stop protection?
3. Did the engine create duplicate execution effects?
4. Are local paper positions/orders divergent from provider or broker state?
5. Are risk reservations, daily limits, and kill switches consistent with account state?

## Correlation model

Every engine operation should emit structured telemetry with:

- `event`: stable machine-readable event name
- `level`: `debug`, `info`, `warn`, or `error`
- `correlationId`: request/job/session correlation id
- `causationId`: parent job/outbox/provider event when available
- bounded identifiers: `accountId`, `strategyVersionId`, `jobType`, `orderId`, `tradeId`, `reasonCode`

Do not log secrets, credentials, tokens, cookies, API keys, or raw request bodies. Telemetry is allowlist/redacted by `redactTelemetryPayload()`.

## Metrics

Metrics are stored in `engine_metrics` with bounded labels in `tags`.

Key metric names:

- `pipeline.stage.count`
- `data.stale.count`
- `job.status.count`
- `execution.order.count`
- `risk.reservation.amount`
- `reconciliation.issue.count`
- `alert.testfire.count`

Allowed labels should be small fixed sets, such as `status`, `stage`, `jobType`, `orderStatus`, `issueType`, `severity`, and `reasonCode`. Never use user IDs, emails, raw URLs, error messages, or request IDs as metric labels.

## Alerts

Engine alerts are published through durable outbox topics:

- `engine.alert.page`: immediate operator action
- `engine.alert.ticket`: investigate during normal operations

Every alert payload includes `correlationId`, optional `causationId`, `issue`, `occurredAt`, and this runbook link.

### `ENGINE_UNPROTECTED_POSITION`

Severity: page

Meaning: an open trade has filled entry quantity not covered by active protective stop quantity.

First checks:

1. Open `/engine` and inspect Active trades.
2. Confirm the trade's entry, stop, and target order leg IDs.
3. If no stop exists, pause entries immediately.
4. Manually create or repair protective exit coverage in paper mode.
5. Run position/risk reconciliation again.

### `ENGINE_OPEN_RISK_LIMIT_BREACH`

Severity: page

Meaning: aggregate open risk exceeds the configured hard limit.

First checks:

1. Confirm active `RiskReservation` rows for the account.
2. Check for duplicate active reservations with the same risk decision.
3. Pause entries.
4. Release stale/terminal reservations only after confirming related orders/trades are terminal.

### `ENGINE_DAILY_LOSS_LIMIT_BREACH`

Severity: page

Meaning: realized intraday loss exceeds the daily limit.

First checks:

1. Confirm `DailyRiskState.realizedPnl` for the session.
2. Pause entries; do not cancel protective exits.
3. Verify no new entry orders are open.
4. Preserve or repair exits for existing positions.

### `ENGINE_DUPLICATE_CLIENT_ORDER_ID`

Severity: page

Meaning: duplicate execution state was detected for a stable client order id.

First checks:

1. Pause entries.
2. Inspect orders with the reported `clientOrderId`.
3. Cancel duplicate open entries when safe.
4. Reconcile fills before releasing any reservation.

### `ENGINE_HEARTBEAT_MISSING` / `ENGINE_HEARTBEAT_STALE`

Severity: ticket

Meaning: engine heartbeat is absent or older than the configured threshold.

First checks:

1. Confirm worker process status from `/api/v1/engine/status`.
2. Check logs by `correlationId` for recent job failures.
3. Verify market data ingestion jobs are not stalled.
4. Restart the worker only after confirming no leased job is mid-critical section.

### `ENGINE_BROKER_POSITION_DIVERGENCE`

Severity: page

Meaning: local position quantity differs from broker/provider position quantity.

First checks:

1. Stop new entries.
2. Compare local fills/orders with provider execution events.
3. Do not retry unknown live submissions until reconciled.
4. Preserve exits for any confirmed open exposure.

## Reconciliation jobs

Use `enqueueReconciliationJobs({ accountId, sessionId })` to enqueue:

- `reconcile:data`
- `reconcile:orders`
- `reconcile:positions-risk`

Each job is idempotent per account/session and should emit metrics for success/failure.

## Test-fire drill

Use the admin-only endpoint:

```http
POST /api/v1/engine/alerts/test-fire
x-correlation-id: <operator-generated-id>
```

Expected result:

1. HTTP `202` response with `alertsPublished: 1`.
2. Durable outbox event on `engine.alert.ticket`.
3. `alert.testfire.count` metric recorded.
4. Structured telemetry event `engine.alert.testfire.completed` includes the same `correlationId`.

Run this drill after alert routing changes and before staged promotion.

## Continuation gate

The continuation gate is an **opt-in** overlay on top of the fixed-N-bar observation window. When enabled in the active trading profile, the engine evaluates the gate at each episode's deadline before force-closing. If the gate says HOLD, the deadline is atomically extended (snapped to the next bar boundary) up to `maxExtensions` times; if the gate says CLOSE, the episode force-closes with a gate-specific exit reason.

**Default: `enabled: false`.** Live behavior is identical to the pre-gate baseline until an operator opts in via the profile editor.

### Five-clause gate

All clauses must pass to HOLD; any failure → CLOSE.

| Clause | Default | Source |
|---|---|---|
| `priceAboveVwap` | `true` | last close > VWAP since entry |
| `priceAboveEma20` | `true` | last close > 20-period EMA (≈100 min on 5-min bars) |
| `noLowerLow` | `true` | min low since entry ≥ min low over prior 3 bars |
| `healthyVolume` | `true` | mean volume since entry ≥ prior-volume baseline |
| `profitThresholdBps` | `10` (0.10%) | (last close − entry fill) / entry fill above the threshold |

### Exit reasons

When the gate is enabled and decides CLOSE, the episode records one of:

- `gate_failed_clauses` — at least one clause failed at the deadline
- `gate_max_extensions` — gate has already extended the deadline `maxExtensions` times
- `gate_data_unavailable` — bar fetch failed or entry leg missing

When the gate is disabled (default), the exit reason is unchanged (`window_expired`).

### Operator-visible signals

- `[ObservationWindowSweep] Sweep complete { sweptCount, extendedCount, tradeIds, extendedTradeIds }` — heartbeat on every poll with non-zero activity
- `extendedCount` in the sweep result tells operators how often the gate held
- `TradeEpisode.continuationExtensionsUsed` and `TradeEpisode.lastGateEvaluationAt` are queryable per-episode

### Idempotency

Extensions are written via `TradeEpisode.updateMany` with `where: { observationDeadline: <original>, status: OPEN }`. Concurrent sweeps see `count: 0` and skip silently; the next poll re-derives from the new deadline.

### Replay evaluator

Before flipping `enabled: true` in production, run `evaluateGateReplay({ signals, barsBySymbol, config, windowBars, barIntervalMinutes })` from `lib/trading-engine/continuation-gate-replay.ts` over a historical dataset. The function returns:

- `gateHeldFraction` — how often the gate held
- `baselineOutcomeReturn` — avg return at the original deadline (no gate)
- `gateOutcomeReturn` — avg return across held + closed outcomes under the gate
- `improvement` — `gateOutcomeReturn − baselineOutcomeReturn` (positive = gate helps)

If `improvement` is non-positive on the historical dataset, leave `enabled: false`. The replay is the only validated way to justify the flip.

## Fault drill checklist

- [ ] Trigger test-fire alert and verify delivery.
- [ ] Simulate an unprotected open trade in a non-production sandbox and verify a page alert.
- [ ] Simulate stale heartbeat and verify a ticket alert.
- [ ] Confirm entries are paused during page-worthy execution/risk incidents.
- [ ] Confirm exit protection remains allowed while paused.
- [ ] Confirm telemetry redaction by searching for `token`, `apiKey`, `authorization`, and `password` in emitted logs.
