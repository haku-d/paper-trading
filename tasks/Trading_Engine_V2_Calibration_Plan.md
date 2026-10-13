# Trading Engine V2 — Profile calibration plan

## Confirmed objective

Optimize net results after stated execution costs with controlled account drawdown, rather than maximizing entry count or forcing a specific IVN trade. Missed chart setups are diagnostics. All variants remain unactivated research drafts; application accounts, active profiles and historical experiment files are untouched.

This document and its scoped checklist preserve the existing `tasks/plan.md` and `tasks/todo.md` rather than overwriting unrelated project work.

## Preflight evidence

1. **Regime-unit defect:** `market-regime.ts` computes session return as a fraction but compares it directly to the configured percentage-point threshold `negativeSessionChangePct = -0.3`. One HOSTILE clause therefore uses −30% instead of intended −0.30%. The independent opening-range clause can still reject. Correct the units and freeze the implementation before calibrating; do not tune the −0.30% threshold in this experiment.
2. **Isolated replay state:** `v2-chart-signal-day-replay.ts` resets cash, peak equity, loss state and positions for every symbol/session. Independent CAD100000 results cannot be summed into a capacity/drawdown-controlled account backtest. A chronological shared-account coordinator is necessary for portfolio claims.
3. **Risk adaptation:** replay currently projects v2 to v1 and converts the absolute risk cap into a percentage of cash. This can implement the planned minimum while flat, and existing tests check the CAD15 bound; it is not simply ignored. Replace the adapter with the canonical runtime-v2 evaluator and verify quantity equivalence/boundaries to prevent divergence.
4. **Costs:** research profiles omit commission fields and therefore use zero commission. Slippage defaults to 5bps. Explicitly pin cost assumptions; do not describe zero fees as verified broker pricing. Realized replay P&L already includes commissions—never subtract twice.
5. **Loss semantics:** replay uses realized P&L locks, while production daily-loss monitoring uses baseline-to-marked equity. Shared-account replay must model the intended account/session halt semantics before ranking controlled drawdown.
6. **Fill policy:** the current fixed-2R bracket is trigger-anchored and rechecked after next-open slippage. It is not guaranteed 2R from actual fill. Preserve this policy for the initial experiment; do not move targets after fill, relax R:R or switch to 2.25R to manufacture acceptance. Record fill-bracket rejection separately.
7. **Selection bias:** the 96-symbol discovery sample is current Yahoo activity/gainers applied backward, not an unbiased point-in-time historical universe. Use a documented historical eligible universe when available; otherwise label the result exploratory and conditional on that biased sample, not independent validation.

## Initial bounded search

After prerequisites pass, test only fields verified to affect the actual replay:

| Parameter | Research values |
|---|---|
| SUPPORTIVE minimum score | 60, 65, 70, 75 |
| NEUTRAL minimum score | Fixed 80 |
| Regime minimum completed 5m bars | 6, 12, 20 |
| Minimum stop distance | 30, 50bps |

Maximum **24 combinations**, including the baseline 75/80, 20 bars, 50bps. Lower stop distance is an explicitly tagged policy experiment—not a rounding repair. Use unique coherent draft identities and retain the 75/80, six-bar, 50bps draft as a diagnostic reference.

Important: ATR14 requires 15 symbol candles. Regime warmups 6 and 12 both become ready before that floor and may produce identical trading decisions. Deduplicate identical economic outcomes rather than treat them as independent confirmations. Do not lower ATR warmup or eligibility to create separation.

Frozen settings: fixed trigger-anchored 2R and minimum R:R2, ATR floor0.35%, HOSTILE rejection, built-in gap exclusion and +5 elevated premium, price/liquidity mandate, absolute/percentage risk caps, cash/exposure/position limits, entry window, EMA periods and exit model. Unconsumed profile fields must not be included in the search.

## Dataset split, declared before retrieval/ranking

Use completed XTSE sessions, derived from the exchange calendar rather than assuming all weekdays trade:

- Training: **2026-08-24 through 2026-09-18**.
- Validation: **2026-09-21 through 2026-09-25**.
- Holdout: **2026-09-28 through 2026-10-06**.
- Previously inspected October7 and October9: **diagnostics only**, never holdout.

**Audit update:** this proposed split must not be frozen as independent validation. Retained October5–6 evaluations contaminate the holdout; older documented result claims and research harnesses overlap training, validation and September28–October2. Exact older execution coverage is incomplete, not proof of cleanliness. See `tasks/Trading_Engine_V2_Calibration_Dataset_Audit.md`. Treat exposed periods as development; an amended contract must explicitly label retrospective selected-sample work exploratory and predeclare a genuinely new holdout after candidate freeze. Synthetic fixtures and prior daily indicator history alone are not natural session evaluations.

**Operative exploratory protocol (next increment):** `tmp-v2-calibration-development-protocol/protocol.json`, SHA256 `90be0dfb0cb52f4f94c61928ae55b6c5c2f67a91184a19a0f6847bc2284a802a`, supersedes the original train/validation/holdout roles for retrospective acquisition. All31 XTSE sessions August24–October6 are exposed development data. The fixed96-name archived discovery sample is selection-biased, not historical exchange membership; no name is excluded based on past gate results or missing coverage. Preserve the same24-combination grid and cost scenarios. Require full coverage for the entire declared sample on every scheduled date before a sweep; incomplete coverage yields no ranking. A new prospective holdout must be declared after candidate freeze and before its outcomes, with contemporaneous membership capture. Its exact dates are not yet assigned because there is no frozen candidate. Exploratory historical results alone cannot justify activation or an independent-validation claim.

**Prior-liquidity sample amendment:** `tmp-v2-calibration-prior-liquidity-sample/sample-protocol.json` fixes20 names chosen from all96 using only the20 XTSE daily sessions before August24. Rank by median daily dollar volume, then ADV, then lexical symbol, after unchanged price/liquidity eligibility. Selection is saved before intraday/coverage inspection; no failed name may be replaced. Same31 development dates,24-combination grid, costs and full-window conservative coverage guard remain. Seven selected streams fail coverage, so no sweep is allowed. See `tasks/Trading_Engine_V2_Calibration_Liquidity_Sample_Results.md`.

Archive each symbol/benchmark response once, including metadata, timestamps, request periods and hashes. All variants consume the same immutable inputs; no live fallback or variant-specific refetch. Require complete sessions; failures reduce coverage and remain failures, not zero-trade successes. Do not screen the universe by future winners or successful gate passes.

No paid service/key or new dependency is authorized by this plan. Missing point-in-time universe/spread/corporate-event data is an explicit limitation, not a fabricated zero or a certification of safety.

## Costs and evaluation rules

Pin two labelled research scenarios before viewing results:

- Baseline: adverse market-fill slippage **5bps**, explicit commission **CAD0.005/share, minimum CAD1/fill**.
- Stress: adverse market-fill slippage **10bps**, same commission rule.

These are conservative research assumptions, not statements of actual broker fees or historical spreads. Market-fill slippage is the combined spread/impact proxy; do not charge an additional fabricated spread. Keep scenarios identical across profiles and clearly retain target-limit fill assumptions. Cost assumptions do not change production profile fees.

Report:

- Net closed-trade expectancy in CAD and R; gross results, slippage assumptions and commissions separately.
- Profit factor, closed-trade count, wins/losses and daily net returns.
- Chronological marked-equity maximum drawdown and capacity/risk violations on the shared account.
- Setup/regime/session contributions, concentration, missing-data coverage and open/pending outcomes.
- Gate funnels and signal counts as diagnostics only.

Use the existing profile maximum drawdown **5%** as an eligibility ceiling, not a promise that gaps cannot exceed it. Require zero measured capacity/risk violations. Preserve the existing minimum research evidence of **30 closed trades**, positive net expectancy and profit factor >1.2; extend the sample if sparse. Thirty trades alone do not establish reliability.

Zero trades means **no performance estimate**, not a winning low-drawdown strategy. Undefined profit factor/expectancy remain undefined. Open positions remain open and marked; do not invent liquidation fills to improve metrics.

Select using training net results subject to drawdown/capacity constraints, prefer nearby stable parameter regions over a single sharp optimum, then use validation to choose/freeze at most one candidate. Only that candidate and the unchanged baseline go to holdout. View holdout once; retuning afterward consumes it and requires a new holdout. Reject a supposed improvement that disappears under the cost stress or is dominated by one trade/session.

## Delivery slices

### Slice1 — Freeze valid decision and cost contracts

- Correct regime percentage units with exact −0.30% boundary tests and the opening-range hostile clause isolated.
- Canonicalize v2 replay risk evaluation without changing numeric caps.
- Pin explicit cost and trigger/fill policy labels; verify cash/fee/risk accounting.

Verification: focused pure/replay tests, changed-file diagnostics and same-input diagnostic comparisons. Existing unrelated test/type-check failures remain documented, not hidden.

### Slice2 — Shared-account chronological research state

- Deterministic simultaneous-candidate ordering, shared cash/positions/pending allocations and carried equity/high-water mark.
- Session-baseline marked-equity loss halts and lifetime rules consistent with declared policy.
- Verify cross-symbol contention, loss halts, session transitions and shuffle invariance before ranking profiles.

This is a prerequisite to portfolio performance claims, not permission to activate sandbox trading.

### Slice3 — Immutable archive and bounded calibration

- Audit universe provenance and split contamination; save the protocol before fetching outcomes.
- Fetch/archive once, evaluate training/validation variants and cost stress, then freeze one eligible candidate—or explicitly report insufficient evidence/no improvement.
- Do not inspect holdout while choosing variants.

### Slice4 — Holdout and recommendation

- Evaluate the frozen candidate and baseline once on holdout.
- Produce evidence-backed recommendation only if coverage, costs, sample size and risk limits support it.
- Record unsupported production-parity assumptions and next verification needs. Any activation/deployment requires separate explicit authorization.

## Acceptance boundary

A calibrated research candidate is not production-ready merely because it backtests well. Real concurrent partial fills, populated upgrade/historical repair, missing feature contracts, and deployed sandbox observation remain separate release acceptance items.
