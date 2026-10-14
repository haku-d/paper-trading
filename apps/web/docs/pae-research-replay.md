# PAE independent event-study replay

A read-only integration of historical data → pressure/base detector → selected R/B signal → quote admission/fee-aware sizing → top-of-book execution → descriptive results.

**Not a capital-constrained portfolio backtest.** Each opportunity starts with the same isolated cash/equity; capital is not shared or compounded. Simultaneous opportunities can collectively require more capital than an account has. Their summed P&L must not be called a portfolio return or equity curve. No orders, database writes, provider calls or broker connections occur. Live remains OFF.

## Run

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-research.ts --input=docs/pae-research.synthetic.example.json
pnpm exec tsx scripts/replay-pae-research.ts --help
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

The **SYNTHETIC** example contains a full 78-bar session, explicit zero fees, assumed latency, a detected range-rejection signal and illustrative quotes. It executes 63 shares at `98.71`, closes at the frozen target `99`, and reports CAD `18.27` net P&L. This is a wiring fixture—not evidence of eligible data, broker fills, verified tariffs, profitability or promotion readiness. Example manifest hashes are placeholders visibly marked by synthetic metadata; use actual recorded versions/hashes for real research.

Exit codes: `0` valid report/help, including no trades or unresolved exposure; `1` invalid arguments; `2` local-file/JSON/schema failure or observed admission/execution quote-data error. Quote-data failures preserve a report with earlier fills/exposure. Missing quote streams and historical audit limitations remain visible in the report rather than silently excluding sessions; inspect `dataLimitedSessions`, individual audits, breaches and unresolved ledgers regardless of exit code.

The CLI reads an explicitly selected ordinary local UTF-8 regular file, <=32 MiB, with the existing no-link/network/device reader policy. Operators must ensure mounts are local and prevent concurrent input-path replacement. Output is one JSON document containing exact-byte `inputSha256` and the research report. The CLI never opens filenames supplied inside the JSON.

## `pae-research.v1` input

See the example for the complete envelope:

- `stage`: **DEVELOPMENT** or **VALIDATION**. FINAL is unsupported and rejected.
- `candidate`: one `mode` (IMMEDIATE/DELAYED) and one `variant` (PAE-R/PAE-B). Run the four combinations separately; this slice neither selects a winner nor combines them into deployment.
- `initialCash`: positive bounded decimal string, used as cash, equity and high-water for **each independent opportunity**. `accountId` is a research label, not a broker account credential.
- `asOf`: explicit Unix-second analysis cutoff; future quote payloads with usable receipt timestamps are deferred before validation. Full report totals and dataset hashes can change when new data are supplied; prior causal decisions/fills must not.
- `manifest`: registration ID/time, declared code/spec SHA256, calendar/universe/corporate-action versions, quote-source label, latency evidence (ASSUMED/MEASURED), and split boundaries. These are **unverified declarations**, not certified audit evidence. A MEASURED label cannot authorize promotion.
- `history`: the existing `pae-history.v1` envelope from `pae-history-replay.md`, including source receipt/label policies and optional explicit prior-20-session dates. Current and prior records retain original bar publication order. B cannot substitute older available dates for missing declared reference sessions.
- `config`: required explicit `fees` and optional conservative `policy`, using the same schemas as entry planning. Missing fees never mean zero. Defaults do not relax v1.2 limits.
- `execution`: all explicit latency/slippage/protection options from `pae-execution-simulation.md`; no assumed defaults are inserted.
- `markets`: per-symbol/session-date quote streams and supplied price-band `tickRule`. Whole-share bid/ask sizes and underlying source `updateId` are mandatory on usable quotes. Quotes use the existing execution schema; do not invent a new ID for unchanged polls.

### Chronological partitions and final withholding

Boundaries are real ISO dates, strictly ascending:

```text
developmentStart <= development sessionDate < validationStart
validationStart  <= validation sessionDate  < finalStart
finalStart       <= final sessionDate       < finalEndExclusive
```

Baseline lengths are 12/6/6 months. Different lengths require an explicit `durationExceptionId` recording advance registration. `registeredAt` must precede development start; this consistency check cannot establish authentic preregistration or immutable configuration.

Only history session-date routing metadata for later/withheld stages is inspected. Their bar outcomes are removed **before** historical adaptation, auditing, signal evaluation or statistics. Development does not evaluate validation/final outcomes; validation may use earlier sessions as causal volume references but reports only validation opportunities. Invalid date/routing metadata cannot be classified and fails closed. Keep final data physically isolated until a later approved final-test workflow; this software guard is not an access-control boundary or proof that an operator has never viewed those files.

The execution horizon is capped one millisecond before **UTC midnight** at the next split boundary, conservatively earlier than Toronto midnight. Normal regular-session trades are unaffected; unresolved exposure is retained at the cap, never carried into or fabricated flat in the next partition. There is no cross-opportunity or cross-split position state in this independent study.

## Causal admission and execution

Signals are derived from the historical detector, not accepted as caller-prepared trading signals. The first terminal quote admission is retained; later quotes cannot reopen a rejected setup or erase a submitted attempt.

Receipt timestamps are never sorted/repaired across time. Within a same-receipt batch, admission and execution share metadata-first event-time/source-ID/stable-row ordering and validate payloads one row at a time. A later malformed payload cannot erase a valid earlier fill just because raw storage order differs. Missing/unusable ordering metadata fails closed because its position cannot be established. A missing or non-string source ID sorts conservatively before valid IDs at equal event times; invalid string IDs sort as supplied and then fail payload validation. These deterministic tie rules are still a proxy, not verified broker source sequence.

Halted snapshots are not admission quotes. Regular but invalid/stale/crossed snapshots retain planner rejection diagnostics. The first valid economic rejection is terminal. Before admission, malformed observable quote rows produce `ADMISSION_DATA_ERROR`; after submission, execution data errors retain earlier fills and the isolated ledger. Quotes later than the analysis cutoff are deferred when their receipt time is usable; an unclassifiable receipt timestamp is an error.

The assumed empty/flat independent account is timestamped at signal availability for sizing. It is not a reconstructed broker portfolio snapshot. The simulator's IOC, partial/recovery exits, fees, frozen S/T/R, targets, BID stops, protection assumptions, time exits and halt limitations are unchanged; see `pae-execution-simulation.md`.

Bounds: <=500 quote streams, <=10,000 rows/stream and <=200,000 quote rows total; <=250,000 retained historical bars before normalization/audit; <=500 evaluated symbol-sessions; <=1,000 regular admission checks/opportunity. Exceeding a bound fails closed. Batch larger research datasets explicitly without treating separate independent reports as shared-account replay.

## Report interpretation

The report retains the declared manifest/configuration, their deterministic hashes, historical source warnings, every evaluated session/audit/detector/signal, entry result, and simulated execution events/fills/ledger.

Summary includes the event funnel, quote/data limitations, partial entries, unresolved/breached trades, net completed CAD/R expectancy, win/loss/breakeven counts, win rate, mean win/loss, profit factor, holding duration, deterministic opportunity-order losing streak and completed P&L by symbol. Monetary aggregates use private Decimal arithmetic and decimal strings.

- Completed metrics include **filled and flat ledgers**, even when later quote corruption reports DATA_ERROR. Losses are never silently discarded.
- Open/unresolved trades are counted and retain their full ledgers, fees and marks, but do not enter completed-trade expectancy/profit factor. Completed-only results can be biased if many positions are unresolved; they cannot establish profitability.
- Nonpositive/anomalous frozen risk yields no invented R denominator. `completedRTrades` and `missingRiskDenominators` disclose the R sample separately.
- No trades means null expectancy. No losing trades means null profit factor with `NO_LOSSES`, not infinity or a promotion verdict. A zero-P&L trade is a breakeven; mean loss is signed negative. Win rate is a fraction.
- Sessions are ordered by session open time, then ASCII symbol. Holding time uses entry fill to final exit fill. Losing streak follows this opportunity order, not a shared account's fill sequence.
- `rejections` is one terminal reason/status per session, while full underlying detector/signal/quote diagnostics remain in individual results. Pending/no-signal statuses are descriptive funnel outcomes, not economic losses.

Always false: `executionAuthorized`, `promotionEligible`, `portfolioReplayCompleted`, `controlsCompleted`, `finalTestEvaluated`. No statistical RETAIN/REJECT verdict is produced.

## Next slices and open evidence

Next: shared-account chronological portfolio replay with cash/risk reservations, simultaneous-signal arbitration, settlement/reuse constraints, marked equity/high-water and account-wide loss actions. Then preregistered controls, cohorts, MAE/MFE, regimes, concentration/leave-one-symbol-out, entry/exit stresses, candidate selection and block-bootstrap evidence, followed by a guarded final-test workflow. These capabilities are **not complete** here.

Real historical eligibility/provenance, a 50-session manual audit, broker measured latency/tariffs/ticks, paper integration, broker failure drills and explicit live approval remain open. A full feature or attractive synthetic result cannot clear them.
