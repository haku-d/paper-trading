# PAE execution simulation (research only)

This slice simulates **one prepared opportunity** under PAE v1.2. It does not submit orders, write account state, reserve real funds, connect a broker, or authorize paper/live deployment. It is not yet a multi-symbol backtest. All results are provisional and promotion-ineligible.

## Run

From `apps/web`:

```sh
pnpm exec tsx scripts/simulate-pae-execution.ts --input=docs/pae-execution.synthetic.example.json
pnpm exec tsx scripts/simulate-pae-execution.ts --help
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

The included **SYNTHETIC** example fills a 62-share entry, sells ten shares at the frozen target, and sells the residual at the signal-boundary time exit. It supplies explicit zero fees; change `entry.config.fees` to a supported nonzero per-order schedule when appropriate. Neither the sample instrument, account, quotes, tick rule nor tariff is real-world evidence.

Exit codes: `0` = valid research result (including an unfilled or still-open position), `1` = argument error, `2` = unsupported file/JSON/input or observed quote-data error. Inspect status, breaches, residual quantity and stale marks; exit code zero is not a successful-trade or safety verdict.

The reader accepts ordinary local UTF-8 regular files up to 32 MiB, with no symlink/junction traversal or explicit network/device paths. Operators must ensure local mounts and prevent concurrent input-path replacement; these checks are not a filesystem authorization boundary. The report hashes exact input bytes. `modelSha256` identifies the fixed model version, parsed entry configuration and execution options; it does not certify code, data or broker capabilities.

## Input and timing contract

- Version: `pae-execution.v1`. `entry` is the prepared entry input documented in `pae-entry-planning.md`; the simulator reruns `planPaeEntry`, rather than accepting a supplied plan. The prepared detector/signal provenance remains the caller's responsibility.
- `entry.asOf` fixes the admission snapshot and must not exceed the simulator `asOf`. Unix timestamps are **seconds**, not milliseconds. Config/fees/tick rules stay frozen for this opportunity.
- Each execution quote extends the entry quote with whole-share `bidSize`, `updateId` and `marketState` (`REGULAR` or `HALTED`). `updateId` identifies an **underlying source market update**, not each poll. Reusing an ID with changed payload is a data error; changing only receipt time is a repeated poll, not refreshed liquidity.
- Received quotes must be in receipt-time order. Equal-receipt updates are ordered by event time, update ID and stable original row index. No trustworthy source-sequence field exists yet: this is a deterministic tie proxy, not broker sequence certification. Acknowledgements precede market updates; scheduled exits follow the whole same-time market batch. Stop owns the residual before target/time when applicable.
- Future rows with valid future receipt times are deferred before payload validation. Observed malformed rows stop further replay but preserve earlier fills and exposure. A row without a usable receipt timestamp cannot be causally classified and causes a data error. Other-symbol rows are ignored when routing headers are valid.
- All options are **explicit and required**; nothing silently picks a latency/fee model. Latency/timeouts range from 0 to 30 seconds, slippage from 0 to 10,000 ticks. Illustrative options: entry latency 0.2 s, exit latency 0.2 s, protection latency 0.1 s, entry quote timeout 2 s, entry/exit slippage one tick, `stopTrigger: "BID"`, `protectionOutcome: "ACKNOWLEDGED"`. These sample latencies are assumptions, not measurements.

## Execution model

1. Simulate one limit IOC submitted at the planner decision time, strictly before signal end +5 s. Entry arrival is submission + entry latency. Use the first valid fresh execution update with event/receipt at or after arrival, up to arrival + quote timeout. This conservative rule waits for a new execution-time update rather than treating an old admission snapshot as a future venue quote. A previously submitted IOC may fill beyond the submission deadline.
2. BUY at ask + adverse entry ticks only if price <= frozen L. Fill at most displayed ask size and intended quantity. Cancel the remainder once; never chase a better quote or top up. A valid zero-size update cancels unfilled. No quote by the timeout cancels the simulated IOC; **this is not a model of an unknown broker order**.
3. Freeze S/T unchanged. Recompute fee-inclusive all-target reward and all-stop loss at actual filled quantity and entry price. Failed RR/risk or a below-stop anomaly requests coordinated recovery and retains all resulting fills/losses. Positive all-stop loss becomes immutable filled-position 1R; nonpositive anomalous loss leaves R null, reports a breach and requests recovery rather than inventing a denominator.
4. Protection acknowledgment occurs at fill + protection latency. Targets require acknowledged active protection and bid >= T; price is conservatively T. BID stops trigger at bid <= S and then wait exit latency. Stop/time/recovery sells use a fresh eligible update at/after exit readiness, bid minus adverse exit ticks—not S. Unexecutable/out-of-band prices remain unresolved and flagged.
5. Consume displayed bid size **once per distinct source update** across all exits, never oversell. Partial targets retain the same target ticket; a stop/time/recovery exit uses its own ticket and owns the residual atomically. This **simulated atomic OCO coordination** does not prove a broker's cancellation, modification or race handling.
6. Holding deadline is signal end +900 s, never fill +900 s. Begin session emergency exit at supplied close -600 s. Acknowledgment missing after two seconds is recorded even during an unresolved recovery. Halts, gaps, missing data and liquidity may leave an open residual: report overdue holding/overnight exposure, never fabricate flat-by-close.

The model is **top-of-book only**: no depth sweep, queue priority, auction routing, empirical latency distribution, broker persistence, real-time outage detection, or durable reconciliation. Large residuals need newer source updates. Do not interpret simulated timeouts as proof that a live order is cancelled. Live unknown-order handling and server-side protective persistence belong to later broker integration/drills.

## Accounting and portfolio boundary

- `createPaeExecutionLedger` is an in-memory isolated trade subledger. It starts from supplied available cash, not total account equity. It separately reports original reservation risk, cash reservations, immutable actual-fill risk, quantities, fees, realized/marked P&L and R.
- Per-order all-in fees use exact **cumulative quantity and notional**. Debit only the difference from the order's previously charged fee; no rounded weighted-average-price calculation and no repeated minimum ticket on partial fills. Separate actual exit orders incur separate fees. Zero is explicit, never a fallback. Per-execution/day tariffs, rebates and separate venue aggregation remain unsupported.
- Mark longs to the latest valid executable bid minus estimated closing fees; continuation of a pending closing ticket charges only its estimated incremental fee. Missing marks yield null valuation; stale/unusable marks remain disclosed and cannot establish risk compliance. Frozen R does not grow when mixed exits add tickets.
- `portfolioDelta` reports trade contributions to cash, open/pending position count, planned risk, invested/reserved capital and day P&L. These are **deltas**, not an authoritative total-account snapshot. Residual planned risk conservatively retains full frozen entry risk until flat. Waiting IOC capital includes the full cash reservation.
- Other holdings and their P&L are frozen at the supplied admission baseline. Under that assumption, eligible updates evaluate baseline + trade realized/marked P&L for the fixed -1.5% daily emergency action and marked 5% drawdown suspension, including losses realized when an exit makes the trade flat. A still-open daily-loss breach requests `RISK_LIMIT` exit; a flat loss still records suspension/threshold flags. Drawdown is measured against a nondecreasing high-water mark, never reset to hide loss.
- This does **not** implement concurrent portfolio arbitration, changing external holdings, settlement/cash reuse, ongoing -1% entry blocking across opportunities, circuit breakers for multiple accounts, or account-wide flattening. A later capital-constrained portfolio replay must consume these deltas and enforce all account policies globally.

## Remaining gates

No historical profitability conclusion, 50-session real-data audit, chronological candidate selection, multi-symbol portfolio validation, paper/broker integration, failure drills or live approval follows from these fixtures. Live remains OFF and unconnected. Next work: connect historical signals/admission/execution into reproducible research and capital-constrained portfolio replay before any paper adapter.
