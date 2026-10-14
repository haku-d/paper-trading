# PAE quote-aware entry planning and configurable fees

Read-only research proposals from a prepared, first-selected PAE-R or PAE-B signal. **No orders, fills, account mutations, durable reservations or live authorization.** The planner does not certify signal provenance, historical eligibility, calendar accuracy, broker capability or profitability. Feed selected outputs from the signal detector; do not manufacture a second setup after rejection.

## Run the synthetic example

From `apps/web`:

```sh
pnpm exec tsx scripts/plan-pae-entry.ts --input=docs/pae-entry.zero-fees.example.json
pnpm exec tsx scripts/plan-pae-entry.ts --help
```

The included `TEST` example is synthetic, not an eligible instrument, actual account, verified exchange tick rule or broker fee schedule. It emits a 62-share research proposal: entry cap `100.21`, stop `99.94`, target `100.7`, planned loss `17.36`, zero buy/sell charges and cash reservation `6275.1502`. Its policy is omitted to exercise the conservative defaults. These numbers are not trading recommendations.

CLI accepts exactly one `--input=<file>` argument, or help. It reuses the bounded local-file reader: <= 32 MiB, valid UTF-8, no UNC/device/URL/ADS paths or symlink/junction traversal. Operators must ensure mounts are local and paths are not concurrently replaced. stdout is one JSON result. Exit codes: 0 evaluation/help (including economic rejection or waiting), 1 arguments, 2 file/JSON/structural-input failure. Always inspect result status/reason; exit 0 is not approval to trade.

Programmatic entry point: `planPaeEntry(raw)` in `lib/trading-engine/pae-entry-planning.ts`. Strict schemas and defaults are exported from `pae-entry-config.ts`; types are in `pae-entry-contracts.ts`. Monetary input fields are decimal STRINGS (at most 18 integer and 12 fractional digits). No float tolerances or implicit zero-fee fallback.

## Fee configuration, including zero

`config.fees` is REQUIRED. All four charge fields may explicitly be `"0"`:

```json
{
  "version": "pae-fees.v1",
  "id": "explicit-zero-fees",
  "currency": "CAD",
  "increment": "0.01",
  "buy": { "fixed": "0", "perShare": "0", "notionalBps": "0", "minimum": "0" },
  "sell": { "fixed": "0", "perShare": "0", "notionalBps": "0", "minimum": "0" }
}
```

A nonzero illustration (NOT a claimed broker tariff):

```json
{
  "version": "pae-fees.v1",
  "id": "illustrative-half-dollar-minimum",
  "currency": "CAD",
  "increment": "0.01",
  "buy": { "fixed": "0", "perShare": "0.001", "notionalBps": "0", "minimum": "0.50" },
  "sell": { "fixed": "0", "perShare": "0.001", "notionalBps": "0", "minimum": "0.50" }
}
```

For a positive whole-share quantity q and order price p:

```text
rawFee = max(minimum, fixed + q*perShare + q*p*notionalBps/10000)
chargedFee = round UP once to a multiple of increment
```

q=0 has no order fee. Buy and sell settings are independent; target and stop sell fees use their respective modeled prices. The initial model is all-in, nonnegative PER-ORDER charges with a minimum on the combined charge. It does not model rebates, separate venue charges outside a commission minimum, maker/taker-specific tariffs, taxes/FX, per-execution minima or per-day aggregation. Unsupported real broker tariffs require a matching model/adapter, not silently configuring zero. A schedule ID is metadata, not verified broker evidence.

`ZERO_PAE_FEE_SCHEDULE` is an explicit frozen convenience value. `createPaeFeeCalculator` validates/clones a schedule once and returns an immutable snapshot with a pure calculator. Private 128-digit Decimal arithmetic preserves bounded-input products without changing global Decimal settings.

**Zero fees do not remove bid/ask spread, stop-slippage allowance, cash buffer, risk caps or the minimum net reward/risk.** Fee rounding increment stays positive even for a zero-charge schedule.

## Prepared input and causal first-quote admission

Input contains session bounds, detector mode, variant, frozen base, first selected signal, quotes in original receipt order, portfolio snapshot, config and explicit Unix-second `asOf`. Base `startTime` is its first constituent bar end label. The selected signal is an upstream precondition; the planner validates timing/geometry but does not reconstruct candle/history qualification from this reduced snapshot.

- Only same-symbol, received-by-asOf quotes can participate. Event/receipt times must be >= signal availability; event cannot exceed receipt.
- Invalid two-sided prices, crossed/unconfirmed locked markets, age > 1 second and absolute clock offset > 250 ms are skipped with evidence. A locked quote requires explicit confirmation. Structural validation covers the entire prepared input before causal domain evaluation.
- The FIRST valid market quote is used. A wide spread, off-tick price, failed ceiling, bad portfolio state, or infeasible quantity is terminal; later convenient quotes are not retried. Already-known backdated rows invalidate publication ordering rather than being sorted into a better result. Later unavailable quotes cannot change the proposal.
- Entry deadline is strictly BEFORE signal-bar boundary + 5 seconds, even when signal publication arrives late. Without a valid quote, the result waits before the deadline and expires at it. Retrospective replay may retain a proposal from an original pre-deadline quote; this is not authorization to submit it now.
- Entry cutoff: min(15:00 Toronto, supplied session close minus 30 minutes).
- Portfolio must be available at the selected receipt and at most 30 seconds old. Its account must be CAD. Kill switch, used-attempt flag, already-open symbol, position cap, daily loss and high-water drawdown block admission.

`quotes.askSize` must already be whole shares, not raw board-lot units. Quote prices/currency and synchronized clocks require an audited upstream source. The synthetic file does not establish those properties.

## Tick rules, frozen prices and sizing

A positive tick increment, rule ID and `[minPrice,maxPriceExclusive)` band are REQUIRED; there is no assumed TSX-wide cent rule. Grid is anchored at zero. All bid/ask, entry, stop, target and modeled adverse stop prices must fit the supplied band. Crossing a tier is rejected, not rounded using an invented rule. An adapter must provide the authoritative historical rule applicable to the complete plan.

- L = min(strategy ceiling rounded DOWN, ask + one tick).
- R: S = base low - 0.0005*L rounded DOWN; T = base high rounded DOWN; require S < L < T.
- B: ask > base high; S = base high - 0.25*base width rounded DOWN; T = L + 2*(L-S) rounded DOWN; require 0 < (L-S)/L <= 1%.
- Modeled adverse stop price = S - stopSlippageTicks*tick. All prices are frozen before any hypothetical submission.
- Holding deadline = signal boundary + 15 minutes, not quote receipt/fill + 15 minutes.

```text
reward(q) = q*(T-L) - buyFee(q,L) - sellFee(q,T)
loss(q) = q*(L-S+stopAllowance) + buyFee(q,L) + sellFee(q,S-stopAllowance)
cashReservation(q) = q*L*(1+cashBufferFraction) + buyFee(q,L)
```

The quote model already represents spread; no duplicate spread fee is subtracted. Admission uses exact cross-multiplication `reward >= minNetRewardRisk*loss`, with positive reward/loss. The displayed ratio is diagnostic. Planned loss is not a guaranteed maximum; gaps, halts and adverse fills can exceed it.

Largest whole-share q must fit liquidity, cash, risk, aggregate risk and invested/reserved capital. Nonnegative charges make these capacity limits monotone, so capacity uses binary search. Rounded fees make reward/risk NONmonotone: the largest capacity quantity may fail while a smaller quantity passes. The planner searches downward rather than binary-searching the ratio. All distinct quantity evaluations count toward the bounded limit; exhaustion rejects `SIZING_SEARCH_LIMIT`, never an unproven quantity.

## Portfolio accounting and defaults

- `cashAvailable`: broker-usable cash AFTER existing pending cash reservations are subtracted.
- `openRisk`: open PLUS pending planned stopped losses.
- `grossExposure`: marked invested capital PLUS existing pending CASH reservations, including their fees/buffers—not just pending stock notional.
- The new FULL cash reservation plus `grossExposure` must fit the capital cap. Cash availability is checked separately. Do not double-subtract old reservations from already-net cash.
- `dayPnl` and marked/high-water equity must include appropriate bid marks and paid/estimated closing fees. The planner cannot verify the snapshot provenance.

Default policy: per-trade planned risk <= 0.5% of session-start equity; aggregate <= 1%; invested/reserved capital <= 90% of current marked equity; 1% notional cash buffer; minimum net RR 1.5; two open/pending positions; 1,000,000 max shares; 10,000 max distinct sizing evaluations; one adverse stop tick. Daily stop-entry at -1% and drawdown suspension at 5% use inclusive thresholds.

`config.policy` may be omitted to use `DEFAULT_PAE_ENTRY_POLICY`. If supplied, it must be complete and within schema bounds: risk/capital/position/count limits cannot exceed the conservative defaults, buffer cannot drop below 1%, and net RR cannot drop below 1.5. Zero stop-slippage ticks is an explicit research stress setting, independent of fees. Freeze and record any changed configuration before evaluation; do not use parameter edits to bypass a suspension.

## Plans are not fills or durable approvals

Every plan is frozen and has `researchOnly: true`, `executionAuthorized: false`. It records fee/tick IDs, normalized config SHA256, first quote index/time, deadlines, exact monetary amounts and quantity. The attempt key binds account/session/symbol/mode/variant/first-signal identity, not quantity or fee edits.

No attempts/reservations are consumed here. A future runner must atomically claim the intent, coordinate competing variants, reconcile UNKNOWN order states, verify actual clock/deadline/freshness after computation, and reserve funds before broker submission. Merely changing fee config must not authorize another attempt. This standalone prepared-input CLI is separate from the history/signal replay CLI; no automatic trade orchestration is added.

Partial fills, IOC acknowledgements, protective stops/OCO, fee reconciliation, residual exits, marked portfolio updates and execution ledgers remain the next implementation slice. Real data QA, untouched validation, paper execution checks and signed live gates remain unfulfilled.
