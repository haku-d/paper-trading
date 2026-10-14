# PAE strategy verification workflow

Authority: `tasks/pae-strategy-v1.2.md`, especially sections 3, 8–11. Live defaults OFF. Software tests and synthetic replay results do not establish profitability, data correctness or permission to trade.

## Current verification status

- Pressure/base, baseline R/B signals and all three controls share causal bar replay by `max(endTime + 1, receivedTime)`, preserving original publication order on equal availability.
- Regression tests prove a late prerequisite cannot replace an already-established gap cancellation or create a setup after termination. Signal/random-offset post-base cursors use that same observation stream.
- Ordering validation uses causal availability, not raw receipt order. A predecessor arriving during its successor's one-second processing delay can be eligible; arrival after the successor becomes usable establishes a terminal gap.
- Raw adapter audits still retain receipt-order defects. A valid causal detector result does not erase those findings or certify a dataset. Experiments still return nonzero for such audited defects while preserving earlier trades/reports.
- Latest software validation: 1,648 PAE tests across 37 suites; full app TypeScript still has unrelated existing diagnostics. See `tasks/pae-validation.md` for coverage, CLI checks and blockers.
- No suitable real historical dataset was found in the repository. Included PAE JSON examples are synthetic; `tmp-chart-replay-bb-v31.json` is a separate two-minute chart replay report, not an audited PAE input.

## 1. Obtain data and document its provenance

Supply a local historical export and provider documentation, not credentials. For detector QA, provide continuous-session five-minute OHLCV with symbol/date, authoritative Toronto session bounds, first continuous-session trade price, timestamp-label convention, and publication/receipt information. The adapter format is documented in `pae-history-replay.md`.

For execution verification, also supply timestamped bid/ask updates, available size, trade conditions/venue coverage, source-update identity and actual fee/tick/account rules. Candle-only results cannot validate fills or pass live promotion gates.

Record before evaluation:

- Provider/export version, original file hashes and retrieval time.
- Coverage dates and symbols; point-in-time identifiers, listing status, delisted-stock exclusions, sectors and corporate actions.
- Calendar evidence, DST/early-close handling and opening/closing auction treatment.
- Recorded receipts or explicitly reconstructed availability; measured delay evidence if reconstruction is used. Unknown/unmeasured assumptions remain provisional.
- Same-clock-slot history for the exact preceding 20 declared trading dates for B; never substitute older available observations.
- Quote venue scope, timestamp precision, clock synchronization, displayed-size units and source-update semantics.

Do not overwrite raw exports or silently sort, deduplicate, interpolate, discard errors or change prices to make setups qualify. The causal replay orders evidence for decisions; the adapter retains original rows and audit findings.

## 2. Run structural/coverage replay before performance research

From `apps/web`, the commands below use existing **synthetic** examples only:

```sh
pnpm exec tsx scripts/replay-pae-history.ts --input=docs/pae-history.example.json --json
pnpm exec tsx scripts/replay-pae-experiments.ts --input=docs/pae-experiments.synthetic.example.json
pnpm exec tsx scripts/replay-pae-portfolio.ts --input=docs/pae-portfolio.synthetic.example.json
pnpm exec vitest run lib/trading-engine/__tests__/pae- --maxWorkers=2 --testTimeout=30000
```

Once a real export is identified, normalize it to the declared history schema and use its actual local path with the history CLI. Archive exact input hash, source declarations, every audit/warning and both detector modes. An exit code of zero is not data approval. Keep missing/rejected/no-trade sessions; do not remove them based on performance.

## 3. Perform the manual audit

Before viewing trade outcomes, freeze the eligible symbol-session population, selection procedure and random seed. Select at least **50 random real symbol-sessions**. If the random sample omits important failure cases, review supplemental gaps/halts/rejections separately and label them supplemental rather than replacing the random sample.

For each selected session record:

| Field | Evidence to retain |
|---|---|
| Identity | Symbol/date, raw file hash, provider identifier, calendar/corporate-action reference |
| Bars | Boundary attribution, receipt availability, auctions, gaps, quality and opening trade |
| Pressure | First qualifying event, running high, close and exact threshold comparison |
| Bases | All eligible windows, preceding-six references, rejection reasons and earliest frozen levels |
| Signals | First R/B selection, invalidation order, signal window and exact20 B volume references |
| Execution, if available | First quote, deadline, ticks, fee-aware quantity, IOC/partial fills, stops/targets/time exits and residual exposure |
| Result | PASS / FAIL / INCONCLUSIVE, discrepancy, reviewer/date and follow-up |

Compare against raw provider records, not only the generated report. Include rejected setups and losses. Do not tune rules to the audited outcomes. Missing evidence is INCONCLUSIVE; provider/data defects remain blockers. This workflow does not automatically set `manualAuditCompleted` or any promotion flag.

## 4. Freeze research, then evaluate edge

After data approval, preregister exact chronological splits: first 12 months development, next 6 validation, next 6 untouched final, unless a different split is registered in advance. Freeze configuration/data/code hashes, fees, measured execution assumptions, controls, seeds and numerical regime definitions.

Evaluate R/B × IMMEDIATE/DELAYED in development/validation. Compare matching controls with coverage/feasibility disclosures and delayed-only results; choose at most one deployment candidate before final inspection. Run shared-account replay, not just independently reset opportunities.

Stratification, shared-account counterfactual stresses, block-bootstrap reporting and guarded final testing remain implementation/evidence work. Existing independent stress reports are not stressed portfolio curves. Current research/experiments/portfolio CLIs intentionally refuse FINAL; do not remove that guard to run an ad hoc final test.

Apply all section 9 gates, including final sample ≥100 trades/60 sessions, positive net expectancy and conservative lower 95% block-bootstrap endpoint, profit factor ≥1.2, positive two-tick-exit-stress expectancy, marked portfolio drawdown <5%, concentration limits and DELAYED incremental evidence. Insufficient samples are INCONCLUSIVE. Preserve all trials and failures.

## 5. Paper and operational verification

Only after the research gates: unchanged paper/shadow for ≥30 sessions and ≥50 filled opportunities, no unexplained detector divergences or safety defects, measured costs reconciled against the model, and broker failure drills. Paper/live adapters, durable state/protection/reconciliation, operator approval and canary sizing gates remain open. No software-validation result authorizes live orders.

## Provisional recent-candle workflow (Yahoo Finance)

When there is no historical export, recent Yahoo five-minute chart candles can be used to inspect PAE pressure/base/signal behavior for a chosen list of symbols. The replay supports both completed sessions and a **current-session completed-bar prefix**. This supplements synthetic tests; it does not replace the real-data audit/backtest or establish tradability. The integration is explicitly experimental: Yahoo's chart endpoint is unofficial and has no API/schema/availability guarantee. Yahoo says its information is provided as-is for informational purposes, is not intended for trading/investing, and must not be redistributed. Review applicable terms before using or retaining the output; do not publish or share Yahoo response data. Source: [Yahoo Finance Exchanges and data providers](https://help.yahoo.com/kb/SLN2310.html).

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-yahoo.ts --help
pnpm exec tsx scripts/replay-pae-yahoo.ts --symbols=BB.TO --days=30 --mode=BOTH
pnpm exec tsx scripts/summarize-pae-yahoo.ts --input=pae-yahoo-report.json
```

Replace `BB.TO` with explicitly selected TSX `.TO` tickers; no auto-selected universe is implied. Options bound range to 1–60 days and symbols to 20. The command makes sequential bounded HTTPS requests to Yahoo's fixed chart hosts, with no credentials, redirect following, database access, broker connection or file-write option. The JSON includes the exact Yahoo responses for local reproducibility; handle it as provider data subject to Yahoo's terms. If retaining a report, store it locally in an access-controlled location; never put it in a public issue, commit or shared artifact. `--help` describes all bounds and exit codes. Node abort/deadline behavior follows the [Node.js AbortSignal documentation](https://nodejs.org/api/globals.html#static-method-abortsignaltimeoutdelay).

The generated report labels every assumption and includes response SHA256, endpoint, fetch timestamp, exclusions, history and replay. It uses modeled Toronto session bounds and cross-checks Yahoo regular periods when available; disagreements exclude the affected sessions. For an as-of time during market hours, it includes only bars whose five-minute interval **and configured decision delay** have elapsed by `asOf`; the active/unfinished candle is excluded as `INCOMPLETE_BAR`. The report warning `CURRENT_SESSION_PREFIX_ONLY` identifies a partial current session. It does not infer a close or classify the unobserved remainder of the session as missing; actual missing bars within the observed prefix remain visible as `MISSING_BAR` audit findings. Completed-session replay likewise requires the supplied bars and does not infer missing observations. The adapter never fills gaps/sorts/deduplicates/adjusts bars, records null-row exclusions, and requires the exact 20 preceding **modeled calendar sessions** for B volume normalization. `--reconstruction-delay-seconds=1` is only a declared assumption: fetch time is not historical bar publication/receipt time. The first 09:30 candle open is only an opening-price proxy. Yahoo candles do not certify auction exclusion, continuous trades, point-in-time corrections, historical eligible universe, bid/ask, spread, displayed size, fees or fills.

The local summary command prints per-session audit, detector, entry-signal (`ENTER_SIGNAL`, `NO_ENTRY_SIGNAL`, `DATA_BLOCKED`, `INCOMPLETE`) and R/B statuses plus aggregate counts while omitting snapshots, bars, and prices; it does not change the source report. `ENTER_SIGNAL` means the candle pattern was selected, not quote admission or an order. Exit outcomes are explicitly `NOT_SIMULATED` because Yahoo candles do not establish an entry fill or executable exit quote. Inspect report `warnings`, `exclusions`, per-session audits and signal statuses. Exit `2` retains its JSON report when observed malformed/corrupt data is detected; investigate instead of suppressing or filtering the affected observations. Missing history alone may produce a provisional report but is not a passing audit. Signal output is **not an order proposal or buy/sell authorization**. This mode never plans entries, calculates P&L, sends alerts/orders, or enables paper/live trading. Use the prepared-input quote-aware research/portfolio workflows only when valid quote, execution, tariff and account assumptions are available.

## Required next input

No extra input is needed for a provisional Yahoo candle replay; provide explicit `.TO` symbols. For actual execution/backtest verification, later obtain timestamped quote/trade history with size and source provenance or a suitable licensed export. Yahoo candles alone cannot satisfy those requirements. Do not share API keys.
