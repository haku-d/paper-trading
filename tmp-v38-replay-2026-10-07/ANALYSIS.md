# Rejected-entry analysis — V38 draft, October 7 replay

## Scope and conclusion

Analysis of the six archived JSON timelines only; no fresh market-data request, profile activation or strategy changes. Profile version `v38-local-3pos-2pct`, CAD 100,000 per simulated run.

**Zero trades were caused by entry eligibility failures, not an observed order/fill failure.** All selected entries were rejected before `ENTRY_PENDING`; risk sizing, fill and lifecycle execution were never reached. Two deterministic contract defects remain, but the classified benchmark regime also legitimately blocks most opportunities. Fixes do not imply a required trade count.

## Funnel and first recorded blockers

- Six successfully completed runs, 78 bars each: **468 symbol/bar evaluations**.
- **391 NO_SIGNAL** rows: no selected entry evaluated (not necessarily no raw marker detected).
- **77 REJECTED** rows, also 77 unique symbol + setup + trigger-bar keys in this experiment.
- **0 ENTRY_PENDING, 0 ENTERED, 0 trades**.
- First recorded blocker: **24 REGIME_HISTORY_INSUFFICIENT**, **53 SCORE_INELIGIBLE**. These partition the 77 rejected rows; they are not the full independently evaluated gate matrix.

| Symbol | Rejected | Regime unready first | Score ineligible first | Unready / hostile / neutral regimes |
|---|---:|---:|---:|---|
| ATH.TO | 16 | 2 | 14 | 2 / 11 / 3 |
| BB.TO | 12 | 4 | 8 | 4 / 6 / 2 |
| BTE.TO | 5 | 2 | 3 | 2 / 2 / 1 |
| BTO.TO | 13 | 3 | 10 | 3 / 8 / 2 |
| MU.TO | 20 | 7 | 13 | 7 / 11 / 2 |
| WCP.TO | 11 | 6 | 5 | 6 / 3 / 2 |
| Total | 77 | 24 | 53 | 24 / 41 / 12 |

## Overlapping reason counts

| Reason | Rejected evaluations |
|---|---:|
| REWARD_RISK_BELOW_MINIMUM | 77 |
| SCORE_INELIGIBLE | 53 |
| STOP_DISTANCE_BELOW_MINIMUM | 26 |
| REGIME_HISTORY_INSUFFICIENT | 24 |
| ATR_UNAVAILABLE | 20 |
| INSUFFICIENT_BARS | 20 |
| ENTRY_OUTSIDE_SESSION_WINDOW | 14 |
| STOP_DISTANCE_ABOVE_MAX_ATR | 6 |
| STOP_DISTANCE_OUTSIDE_ATR_RANGE | 6 |
| SIGNAL_BELOW_THRESHOLD | 6 |
| ENTRY_AFTER_FORCED_EXIT_CUTOFF | 6 |
| LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL | 2 |

Rows may have multiple reasons. ATR unavailable and insufficient bars occur on the same 20 rows. Above-max-ATR and outside-ATR-range occur on the same six rows. They are not additional missed trades.

## 1. Guaranteed target-policy rejection: 2R versus 2.25R

`v2-chart-signal-day-replay.ts:288–291` constructs distance as max(ATR, 50 bps of price), rounds the stop to eight decimals, and sets target to entry + 2 × distance. The draft requires `quality.minRewardRisk = 2.25`.

Hence the intended 2R bracket fails the 2.25R threshold in every selected-entry evaluation. All 77 rows report this. No row has R:R as its sole recorded failure, however; fixing target-policy coherence alone would not have released an entry in this sample. Resolve the authoritative exit policy through named research variants rather than quietly changing the active threshold.

## 2. Incorrect scorer units block all 53 regime-ready candidates

`v2-chart-features.ts:12–15,50` supplies ATR / price as a fraction. `momentum-score.ts:174` compares that input with `0.35` as percentage points. For illustration, a genuine 0.8% ATR is supplied as 0.008 and marked below 0.35; the correct percentage-point value would be 0.8. The current comparison effectively requires 35% ATR/price to avoid the volatility floor.

All 53 evaluations with a classified regime return SCORE_INELIGIBLE before the regime gate. Total score does not override hard ineligibility: saved score totals reach 80 and still reject. The first increment was identity/diagnostic work, not the planned unit repair.

Unavailable ATR also defaults to zero in the feature builder, obscuring missing versus genuinely low volatility. The earlier 24 unready-regime candidates never call `decideV2Entry`, so they do not receive SCORE_INELIGIBLE even though the shared feature calculation runs.

Actual corrected ATR eligibility cannot be reconstructed per row: archived timelines do not contain symbol bars, ATR measurements or scorer factor evidence. Do not label all 53 legitimate trading opportunities.

## 3. Hidden independent blocker: HOSTILE regime

Of the 53 regime-ready rejected evaluations:

- **41 HOSTILE**: new long entries would remain prohibited after fixing scorer units.
- **12 NEUTRAL**: applicable minimum score is **80**, not the generic `quality.minScore = 68`.
- **0 SUPPORTIVE**.

The raw regime decision is retained in the timelines. HOSTILE reasons include benchmark price below opening-range low and below VWAP. `decideV2Entry` checks scorer ineligibility before `evaluateRegimeGate`, explaining why no `REGIME_HOSTILE_NO_ENTRY` appears among the recorded primary reasons. An absent downstream reason is not evidence of a passed downstream gate.

All 77 selected-entry evaluations have NORMAL gap bands. Gap exclusion/elevated premium is not an observed cause in this sample. No loss lock or risk rejection appears; no risk reservation was reached.

## 4. Warmup conflicts with the early entry window

The profile permits entries from **09:40 to before 14:30 Toronto time**. It requires 20 current-session benchmark bars for regime readiness. First classified observation is **11:10 Toronto (15:10 UTC)**; its regime is HOSTILE.

- **24** selected-entry evaluations before readiness carry REGIME_HISTORY_INSUFFICIENT (09:45–11:05 Toronto).
- **20** of those also lack ATR/required 15 symbol bars; ATR becomes available on a contiguous 15-bar prefix at approximately **10:45 Toronto**.
- **14** selected entries are at/after the 14:30 configured entry boundary; **six** are additionally at/after the 15:30 forced-exit cutoff.

This is session warmup, not evidence of failed provider requests: all runs processed complete 78-bar sessions. The replay validates benchmark daily history but builds regime classification from current-session intraday prefixes; retained daily history does not remove the intraday readiness requirement. Decisions use completed bar close times, not bar open times.

## 5. Stop rejections: demonstrated quantization defect and possible infeasible bounds

The replay chooses `max(ATR, minimum bps distance)` before rounding the stop. Quality subsequently computes risk from the rounded stop and compares it using an absolute `1e-9` tolerance.

Nearest eight-decimal rounding can raise the stop by approximately `5e-9`, reducing distance by more than the tolerance. An independent local reproduction using the real pure quality evaluator demonstrated:

| Quantity | Value |
|---|---:|
| Entry | 10.000000007 |
| ATR | approximately 0.02 |
| 50 bps minimum distance | 0.050000000035000006 |
| Rounded stop | 9.95000001 |
| Evaluated risk distance | 0.04999999700000046 |
| Shortfall | approximately 3.035e-9 |

Rounded stop returns STOP_DISTANCE_BELOW_MINIMUM; the unrounded control does not. This proves a general construction/validation mismatch. **It does not prove rounding caused each of the 26 historical rows**, whose exact price/stop/ATR measurements were not retained. Do not respond by lowering the minimum; use coherent price precision/directional quantization and verify the actual bracket.

For the six above-max-ATR evaluations, accepted distance must satisfy:

`max(0.005 × entry, 0.5 × ATR) ≤ distance ≤ 3 × ATR`.

Feasibility therefore requires ATR/entry ≥ approximately **0.166667%**. A 50-bps minimum with ATR/price of 0.1% requires a 5-ATR stop, outside the 3-ATR maximum; no stop satisfies both limits. A local real-evaluator fixture confirms that rejection. Exact attribution of the six saved rows remains unavailable without their measurements. Clamping the stop to the upper bound can simply violate the lower bound.

## 6. Which fixes could plausibly release an entry?

Descriptive filtering of recorded failures, **not a counterfactual replay**:

1. Remove only R:R reason: **zero** rows have no other recorded failure.
2. Remove R:R and SCORE_INELIGIBLE: **18** rows have no other recorded failure.
3. Inspect those 18 retained regimes: **16 HOSTILE**, **two NEUTRAL**. The hostile rows remain forbidden.

| Remaining neutral row | Observation Toronto / UTC | Setup | Current score | Interpretation |
|---|---|---|---:|---|
| BB.TO | 13:45 / 17:45 | candle_pattern_entry | 45 | Volatility contributes at most 20 points. A units-only correction could raise this to at most 65, below neutral minimum 80. |
| BTO.TO | 13:10 / 17:10 | breakout_candidate | 74 | Best frozen-prefix diagnostic candidate. Corrected eligible volatility contributes at least eight points, potentially clearing 80; exact ATR eligibility and subsequent sizing/fill gates are unknown. |

The other ten NEUTRAL rows also fail stop, signal or related quality checks. This leaves **one particularly useful reproduction candidate**, not one proven missed trade. Obtain BTO.TO's exact prefix through bar open 13:05 / close 13:10 Toronto, symbol/benchmark/daily inputs and provider metadata; evaluate corrected units and a coherent policy without removing safety gates. A fresh fetch must be labeled a new dataset, not the original frozen prefix.

## Recommended next work

1. Correct and test ATR units/null semantics without changing the volatility floor.
2. Resolve 2R/2.25R target policy explicitly and compare named research variants on identical archived inputs.
3. Repair stop quantization/precision at construction, retaining lower/upper protections; persist actual input and threshold evidence in replay output.
4. Reproduce BTO.TO 13:10 as the highest-value candidate, then test warmup/readiness semantics and valid lifecycle fixtures.
5. Keep hostile-market, session, liquidity, risk and corporate-action policies effective. Do not tune them merely to obtain trades.

## Evidence and validation

`analysis.json` provides reconciled aggregates; `rejected-candidates.csv` contains all 77 rows with symbol/setup/trigger key, observed time, score, regime and reasons. Counts reconcile with all six saved summaries; no duplicate symbol/setup/trigger keys were found. Stop fixtures were evaluated locally without network or DB access. No code fixes or deployment-performance claims are part of this analysis.

These findings explain this October 7 research sample. They are not evidence about a live account, production worker execution, other sessions, strategy profitability or exact incident reproduction.
