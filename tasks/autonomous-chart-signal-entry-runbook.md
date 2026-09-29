# Runbook: Autonomous Paper Entry from 2m Chart Signals

## Purpose

Autonomous paper entry uses watchlist symbols and fresh 2-minute chart candidate signals. In autonomous mode, entries do **not** use shadow/rules analysis as the trigger.

```text
watchlist symbol
  → quote + completed 2m bars + daily bars
  → detectTradeCandidateSignals
  → select latest actionable chart entry signal
  → sequence guard / duplicate suppression
  → direct quality gate
  → daily-loss guard
  → risk evaluation + allocation preview
  → deterministic trade plan + paper order
```

## Mode behavior

### Autonomous mode enabled

`runWatchlistScannerTick({ autonomousPaperEngine: true, accountId })` calls:

- `runAutonomousChartSignalForSymbol`

It does **not** call:

- `runShadowAnalysisForSymbol`
- rules analysis
- news fetches

### Autonomous mode disabled

The watchlist scanner preserves the existing analysis behavior and calls `runShadowAnalysisForSymbol` for watchlist symbols.

## Data policy

- Entry interval: `2m`
- Intraday range: `1d`
- Daily range: `3mo`
- During open sessions, the active/incomplete 2m candle is excluded.
- Entries require enough completed bars for the detector/quality gate.
- Entries are blocked at or after `session.forcedExitAt`.

## Signal policy

A signal can create an entry only when selected by `selectChartEntrySignal`:

- `direction === "in"`
- strength is `confirmed` or `strong` by default
- signal is on the latest completed 2m bar by default
- same-bar or newer `out` signal vetoes entry
- marker maps to a supported long-entry setup

Supported entry markers currently include:

- `momentum_breakout`
- `breakout_candidate`
- `range_expansion`
- `vwap_reclaim`
- `sma_reclaim`
- `candle_pattern_entry`
- `volume_expansion`

## Repeated `in` signal behavior

Repeated entry signals are expected. V1 does not pyramid or scale in.

If a fresh `in` signal arrives while any of these are true, no new order is created:

- active entry order exists
- active trade plan exists
- open trade exists
- open position exists
- cooldown/exit-indicated state suppresses entry

The runner returns `SEQUENCE_IGNORED` with the sequence outcome, for example:

- `ENTRY_ALREADY_PENDING`
- `PYRAMIDING_DISABLED`
- `EXIT_INDICATED`
- `COOLDOWN`

## `out` signal behavior

V1 behavior:

- `out` signals never create entries.
- `out`-only signals return `NO_SIGNAL` with reason `OUT_ONLY`.
- same-bar or newer `out` signals suppress entries with reason `OUT_SIGNAL_VETO`.
- `out` signals are logged with marker id, strength, confidence, marker time, and bar index.

Future behavior to decide separately:

- cancel pending entry
- tighten stop
- force exit current trade
- route to exit-management planning

## Observability

V1 uses structured logs rather than a new DB sequence table.

Important log events:

- `[AutonomousChartSignalRunner] Signal selected`
- `[AutonomousChartSignalRunner] Signal skipped`
- `[AutonomousChartSignalRunner] Sequence ignored`
- `[AutonomousChartSignalRunner] Quality rejected`
- `[AutonomousChartSignalRunner] Entry blocked`
- `[AutonomousChartSignalRunner] Symbol completed`
- `[AutonomousPaperEngine] Allocation preview`

Each selected/skipped/sequence log includes enough fields to reconstruct the signal sequence:

- `symbol`
- `markerId`
- `direction`
- `strength`
- `confidence`
- `markerTime`
- `barIndex`
- outcome/reason fields where applicable

Add explicit DB persistence later only if logs are not enough for audit/replay needs.

## Expected runner outcomes

`runAutonomousChartSignalForSymbol` returns:

- `ENTRY_CREATED` — paper entry order created.
- `NO_SIGNAL` — no actionable entry signal, market/data skip, out-only signal, stale signal, or entrypoint returned null.
- `SEQUENCE_IGNORED` — signal was valid but duplicate/position state suppressed entry.
- `QUALITY_REJECTED` — direct chart quality gate failed.
- `RISK_REJECTED` — risk evaluation rejected the trade.
- `PLANNING_REJECTED` — deterministic trade plan rejected.
- `BLOCKED` — missing account, daily-loss halt, permissions, kill switch, disabled entry, or reservation block.
- `ERROR` — unexpected failure caught by the runner.

## Safety checks

- Watchlist-only symbol universe.
- Account required for autonomous execution.
- Daily-loss monitor halts entries around the configured max daily loss, default `2%`.
- Entry cancellation, protective exits, forced exits, and risk release remain allowed after daily-loss halt.
- Held positions use trade-plan `timeExitAt = forcedExitAt`, now 30 minutes before close.
- Allocation preview is logged before order submission and includes buying power required.

## Rollback / disable procedure

Use one of these controls:

1. Disable autonomous paper mode for the account through account execution tasks.
2. Set `TRADING_ENGINE_AUTONOMOUS_PAPER` off / false for worker startup.
3. Stop account watchlist scan tasks if autonomous scanning should stop entirely.
4. Activate/leave active an account or strategy engine kill switch to block entries while allowing exits.

After disabling, verify:

- scanner logs no longer show direct chart-signal entry attempts.
- account tasks no longer run autonomous payloads.
- open positions still have protective/forced-exit management available.
