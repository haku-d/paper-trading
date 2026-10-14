# PAE shared-account portfolio replay

Read-only historical replay of **one account**, initially flat, trading one declared IMMEDIATE/DELAYED + R/B combination. It shares evolving cash, reservations, positions, stopped risk and marked equity across opportunities. It does not reset capital after a trade or at the next session.

No broker calls, credentials, database writes or live/paper orders. Reports remain provisional and promotion-ineligible. Controls, selection/statistical evidence, real-data QA and deployment approval are still separate gates.

## Run

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-portfolio.ts --input=docs/pae-portfolio.synthetic.example.json
pnpm exec tsx scripts/replay-pae-portfolio.ts --help
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

The **SYNTHETIC** example declares CAD 7,000 and three simultaneous opportunities (AAA/BBB/CCC). AAA wins the ASCII tie and reserves a 63-share IOC; the full reservation consumes enough capacity that BBB/CCC are rejected. AAA fills at `98.71` and closes at target `99`; ending account equity/cash is `7018.27` with explicit zero fees. This demonstrates wiring and capacity—not market profitability or obtainable fills.

Exit codes: `0` valid research report/help, including no trades, loss actions, or unclosed exposure; `1` invalid arguments; `2` unsupported file/schema/JSON or observed quote/settlement data error. For observed errors the report preserves earlier fills and account state. Inspect residual positions, reservations, stale marks, suspended state and breaches even when exit code is zero.

The CLI accepts one explicitly selected ordinary local UTF-8 regular file up to 32 MiB using the existing no-link/network/device reader. Operators must ensure local mounts and prevent concurrent path replacement. No paths embedded in the JSON are opened. Output is one JSON document with exact input-byte SHA256 and the portfolio report.

## Input: `pae-portfolio.v1`

Use the research envelope from `pae-research-replay.md`, change `version` to `pae-portfolio.v1`, and add required `settlement`:

```json
{
  "mode": "IMMEDIATE_REUSE",
  "releases": []
}
```

or:

```json
{
  "mode": "DECLARED_RELEASES",
  "releases": [
    { "saleSessionDate": "2026-03-09", "availableTime": 1773149400 }
  ]
}
```

The latter timestamp is illustrative, not a verified settlement calendar. Pick actual preregistered account/broker-usable release times for real research; the replay does not infer T+1, holidays, account permissions or broker buying power.

- IMMEDIATE_REUSE is an explicit research assumption, not a free default. All proceeds can be reused after the modeled sale is reconciled.
- DECLARED_RELEASES withholds each SELL's positive net proceeds (`notional - incremental fee`) until the release timestamp for its **Toronto fill date**. Missing declarations withhold those proceeds indefinitely. Unsettled cash remains part of account cash/equity but is excluded from entry buying power.
- Release times must be **after the actual fill**. An already-past release declaration is a recorded data/configuration breach: suspend entries, retain the sale and hold its credit unavailable. Each date may be declared once. A declaration is not proof that settlement/reuse was permitted.
- Negative sale credits reduce cash rather than becoming negative unsettled credits. Observed insolvency/capacity overruns are retained and flagged, never erased to manufacture compliant balances.

Fees, including explicit zero, and execution latency/slippage/protection options remain required. Policy defaults retain the v1.2 research limits. Per-symbol/session tick bands are still declarations, not exchange certification. Manifest versions/hashes/preregistration remain unverified.

Only DEVELOPMENT and VALIDATION are supported. Final outcomes are withheld before historical adaptation; FINAL requests are rejected. Each selected partition starts with its explicitly declared initial flat cash, not positions/P&L imported from another partition. Within that partition, cash/equity and unresolved positions carry across supplied sessions. The conservative UTC split cutoff preserves unresolved exposure and never carries it into the next split.

## Event ordering and execution

Historical signals are derived using the shared detector and causal prior-20-date B references. Orders are sized only when a valid admission quote becomes observable, using the **current account snapshot**, not an independently simulated future trade outcome.

At a replay timestamp:

1. Advance existing execution engines through earlier timers and equal-time acknowledgements.
2. Establish the declared session-start equity when the session opens; release eligible settled credits.
3. Process observable market updates globally by event time, underlying update ID, symbol and stable recorded row index. Existing positions can fill/exit here. Capture marked account state after updates.
4. Process remaining same-time execution timers, apply known data-error suspensions and account-wide loss actions.
5. Admit eligible opportunities by earliest signal availability, then ASCII symbol. The first valid economic rejection is terminal; do not queue it for better cash or quotes. An accepted attempt remains consumed even if the IOC later cancels unfilled.

Receipt order within a source stream is never repaired. Future rows remain **cursor barriers**: their payloads are deferred, and following backdated rows cannot leak into an earlier replay prefix. Invalid/backdated rows are reported when encountered, retaining the preceding reconciled prefix. Same-receipt metadata is ordered before payload validation. Missing ordering/receipt metadata fails closed.

Source-update fingerprints are tracked independently of execution-engine creation, scoped to each declared market stream. Receipt time is excluded: unchanged repeated polls do not create new liquidity. Changed payloads under the same source ID are errors before admissions, including conflicts observed before any signal. Providers with restarting IDs must normalize them into true underlying-update identities.

**Admission evidence and execution books are distinct.** The first valid quote freezes L/S/T and intended quantity. By the later new-admission phase, another same-time update may have replaced that book. A zero-latency IOC uses only the latest observed submission-time book; it cannot rewind to superseded liquidity. A newer ask above L correctly makes the IOC unfilled. Positive latency waits for eligible later execution updates. There is no clipping to L, chasing or topping up.

Execution uses the same incremental machine as the isolated simulator, with its local account risk actions disabled so the shared ledger owns global policy. Protection, quantity/fee-aware recovery, frozen levels/R, BID gap stops, targets, per-update displayed liquidity, partial exits and separate ticket fees remain active. Simulated cancellation and atomic OCO coordination are assumptions—not proof of unknown-order resolution, broker persistence or race safety.

Same-time marked loss crossings latch account actions even if a later update recovers the mark; cancellation/flattening occurs after the market batch, using the then-current executable book and configured latency. Previously triggered stop/closing orders retain residual ownership. No liquidity is consumed twice to force an emergency flat position.

## Account ledger and policies

- Account cash is initial cash plus **actual trade cash deltas**, never the sum of each shadow ledger's seed balances. Cumulative updates are idempotent.
- Pending IOC reservations include notional, BUY fees and the buffer. Usable cash subtracts both pending reservations and unsettled sale credits. Release reservations only after modeled cancellation/fill reconciliation.
- Open/pending stopped risk is included in subsequent sizing. Residual positions conservatively retain their full frozen filled-position risk until flat; risk is not reduced just because a target partially filled.
- Invested/reserved capital uses marked invested notional plus full pending cash reservations. At most two open/pending positions, one per symbol, and one accepted attempt per symbol/session under the declared policy.
- Marked equity includes actual realized P&L and bid-valued open exposure net of estimated closing fees. Missing values produce null equity; stale/unusable marks remain disclosed and block new entries. A stale last value is not evidence of risk compliance.
- Session-start equity is frozen at the declared open. The next session resets daily loss actions, **not cash, high-water, drawdown or persistent suspension**. Missing opening valuation blocks that session rather than inventing a baseline.
- At the configured daily entry-stop threshold (default -1%), stop new admissions for the session. At -1.5%, cancel pending entries and request coordinated exits for all residual positions. At the configured marked drawdown threshold (default 5%), suspend entries pending review.
- Recorded execution safety/data breaches suspend new entries conservatively. Gaps, halts, unavailable liquidity and uncertain data may prevent an exit; preserve residual exposure/reservations and report overdue/overnight breaches. Never fabricate flat-by-close.

`equitySeries` records chronological account snapshots, including marks-usable state, cash/reservations/unsettled balance, session P&L, high-water and observed drawdown. `account` is the final shared state. `actions` preserves admissions, data errors and account actions. Full per-session detector/signal/admission/execution ledgers remain available.

Completed-trade descriptive statistics reuse the research summary: retain flat filled losses even after a later data error, exclude unresolved trades from completed expectancy, disclose missing R denominators, and do not invent infinite profit factor. The summary losing streak remains deterministic opportunity-order, not fill-completion-order. Account equity/drawdown comes from the shared ledger—not the sum of isolated completed profits.

## Bounds and unresolved evidence

Existing research bounds still apply; shared replay additionally allows at most **20,000 quotes whose receipts fall within the analysis horizon**, including unclassifiable rows. Future source rows remain barriers without payload evaluation. There are no continuation/resume checkpoints yet: do not split a shared-account run into independent resets and claim a continuous equity curve.

This is a top-of-book deterministic proxy, with declared latency, source-sequence tie rules, settlement releases and simulated atomic OCO. It does not certify queue priority, full-depth capacity, real brokerage buying power, corporate actions on carried overnight positions, reconciled broker unknown states or canary risk profiles. Overnight exposure is retained and blocks admission through conservative suspension; provider/calendar/corporate-action evidence remains required.

Still open: audited real datasets and the 50-session manual audit, preregistered controls/cohorts/regimes, stress orchestration, statistical promotion gates and untouched candidate-selected final testing, paper/broker adapters and failure drills, signed live manifest and explicit canary approval. All execution/promotion authorization flags remain false.
