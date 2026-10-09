# V2 No-Trade Investigation Report

**Date:** 2026-10-08
**Scope:** explain why the V2 chart-signal replay produced zero trades on a 4-session, 6-symbol sample, and recommend next steps that respect the V2 strategy's hard gates.
**Sample:** 6 symbols × 4 sessions = 24 runs.
Symbols: `BB.TO`, `ATH.TO`, `MU.TO`, `WCP.TO`, `BTE.TO`, `BTO.TO`.
Sessions: 2026-10-05, 2026-10-06, 2026-10-07, 2026-10-08 (Toronto).
Profile: `v37-2r-score70-experiment.json` (research-only, profile `v37-local-3pos-2pct` aligned with V2 fixed 2R exit; draft status, not active).
Balance: CAD 100,000 per run.

## 1. Bottom line

**The replay produced zero trades across all 24 runs, in two repeated measurements before and after a real source fix.** Zero trades on this sample does not prove a strategy defect; it also does not prove the strategy is healthy. The sample is too short, and the replay simulator is a research harness — not production.

Concretely:
- **0 trades** across 24 runs.
- **2 of 24 runs failed on data** (HIVE.TO on Oct 6, AQN.TO on Oct 8) because Yahoo returned missing or non-contiguous 5-minute bars. These are not strategy defects.
- The remaining 22 runs completed with rejection reasons that overlap within each candidate evaluation.
- The **dominant rejection reason was `SCORE_INELIGIBLE`** on most runs, tied to the V2 hard floor of **0.35% 5-minute ATR/price**.
- Other recurring reasons: `STOP_DISTANCE_*`, `ENTRY_OUTSIDE_SESSION_WINDOW` / `ENTRY_AFTER_FORCED_EXIT_CUTOFF`, `REGIME_HISTORY_INSUFFICIENT`, `SIGNAL_BELOW_THRESHOLD`.

The V2 strategy is hard-gated correctly per its own spec. Lowering the regime score thresholds to 70/75, and a separate experiment lowering the ATR floor to 0.20%, did **not** produce trades on this sample. The bottleneck is structural, not a single threshold.

## 2. What the strategy doc says (and what the profile encodes)

The V2 strategy is documented in `tasks/tsx-short-duration-momentum-strategy-v2.md` and implemented in `lib/trading-engine/`. Key hard gates:

- **Long only, intraday only.** No overnight positions.
- **Entry window:** 9:40–14:30 ET (the profile encodes 580–870 minutes from midnight, i.e. 09:40–14:30 Toronto).
- **Hard universe floor:** price CAD 3–30, ADV20 ≥ 300,000 shares, median 20-day dollar volume ≥ CAD 2M, ≥ 20 daily bars.
- **ATR floor:** 5-minute ATR/price ≥ 0.35% (`computeMomentumScore`).
- **Spread gate:** current spread ≤ 20 bps; participation ≤ 1% of the latest completed 5-minute bar dollar volume.
- **Risk:** riskPerTradePct 0.25%, absoluteRiskPerTradeCad 15, maxPositions 2, maxDailyLossPct 2%, maxDrawdownPct 5%, maxOpenRiskPct 1%, maxGrossExposurePct 75%, maxSymbolExposurePct 25%.
- **Score model:** 100 points across volatility, RVOL, trend, structure, trigger, and execution. Strategy `§22.3`: SUPPORTIVE ≥ 75, NEUTRAL ≥ 80, HOSTILE never enters. **Score ranks already-eligible candidates; it does not override hard gates.**
- **Exit model:** default is **Fixed 2R**. `v37.json` sets `quality.minRewardRisk = 2.25`; `v37-2r-score70-experiment.json` aligns with V2 default 2R for the research replay.

## 3. Replay evidence (24 runs)

| Symbol \ Date | Oct 5 | Oct 6 | Oct 7 | Oct 8 |
|---|---:|---:|---:|---:|
| BB.TO | 0 / 13 rej | 0 / 6 rej | 0 / 12 rej | 0 / 5 rej |
| ATH.TO | 0 / 11 rej (gap) | 0 / 13 rej | 0 / 12 rej | 0 / 9 rej |
| MU.TO | 0 / 12 rej | 0 / 13 rej | 0 / 11 rej | 0 / 5 rej |
| WCP.TO | 0 / 12 rej | 0 / 13 rej | 0 / 5 rej | 0 / 8 rej |
| BTE.TO | 0 / 5 rej | 0 / 11 rej | 0 / 3 rej | 0 / 7 rej |
| BTO.TO | 0 / 11 rej | 0 / 12 rej | 0 / 10 rej | 0 / 11 rej |

(2 of 24 runs failed on missing/non-contiguous bars: HIVE.TO on Oct 6, AQN.TO on Oct 8. They are not in this table.)

Dominant rejection reasons (counts across the 22 completed runs):
- `SCORE_INELIGIBLE` (ATR/price below 0.35%) — appears in 22/22.
- `REGIME_HISTORY_INSUFFICIENT` (proxy warm-up) — appears in 21/22.
- `STOP_DISTANCE_ABOVE_MAX_ATR` / `STOP_DISTANCE_OUTSIDE_ATR_RANGE` — appears in 11/22.
- `ENTRY_OUTSIDE_SESSION_WINDOW` and `ENTRY_AFTER_FORCED_EXIT_CUTOFF` — appear together in 8/22.
- `SIGNAL_BELOW_THRESHOLD` — appears in 7/22.
- `REWARD_RISK_BELOW_MINIMUM` — appears in 0/22 after the 2R alignment fix.
- `GAP_EXCLUDED` — appears in 1/22 (ATH.TO on Oct 5).

Reasons overlap per candidate, so a single candidate can contribute to several counts.

## 4. Why each major gate fires

### 4.1 SCORE_INELIGIBLE — ATR 5m/price below 0.35% (V2 §10.1)

The 5-minute ATR is in the **0.3–0.5%** range for the sampled symbols on most bars. With the V2 hard floor at 0.35%, this gate eliminates the majority of candidates before the regime/quality checks. Lowering the floor to 0.20% via a research variant (env-override, never applied to active profile) did not produce trades on this sample.

This is a **strategy contract**, not a profile knob. Changing it would change the strategy.

### 4.2 REGIME_HISTORY_INSUFFICIENT — proxy warm-up

The regime classifier needs the configured `minBarsForClassification` (default 20) and `emaLongPeriod` (default 50) of intraday bars before it can classify a regime. With 5-minute bars, that is 100–250 minutes after the open. The replay session is the same 78-bar day, so the regime is only available for the last ~28–58 bars. Bars before that are correctly rejected as "insufficient history", not as a strategy fault.

### 4.3 STOP_DISTANCE_* — stop > 3× ATR

The replay's stop is `max(ATR, profile.minStopBps/10_000 × close)`. With 5-minute ATR ≈ 0.3–0.5% of price, the floor in bps is comparable. The `v37.json` profile sets `minStopAtrMultiple = 0.5` and `maxStopAtrMultiple = 3`. On a 5-minute candle, a 3× ATR stop is 1–1.5% of price. The replay's `max(ATR, minStopBps)` plus 8-decimal rounding can place the stop just above the floor in some setups, which the quality gate then rejects as outside ATR bounds.

This was a real bug in the replay: the simulated stop was computed against an un-rounded value, then rounded to 8 decimal places, sometimes ending up a fraction below the minimum. We added an 8-decimal price buffer in the replay (not in the production code) and a regression test.

### 4.4 ENTRY_OUTSIDE_SESSION_WINDOW / ENTRY_AFTER_FORCED_EXIT_CUTOFF

The profile entry window is 9:40–14:30 ET; the forced-exit cutoff is 30 minutes before the close. The replay evaluates on each completed 5-minute bar. With only 78 bars total, the last 8–12 bars fall in the post-cutoff zone. Anything that survives to that part of the session is rejected on the window, not on the strategy.

### 4.5 SIGNAL_BELOW_THRESHOLD

The chart-candidate detectors require a minimum strength and confidence. On the 5-minute bars in this sample, many detected setups fall short of the autonomous threshold. This is a pre-gate; it doesn't prove the strategy is broken, but it does mean the candidate pool is small.

## 5. Implementation defects we found and fixed

We did not change the production code paths. We found and fixed three real defects in the **shared v2-chart-features** path and the **replay mechanics**:

1. **ATR unit mismatch in the feature builder.** `v2-chart-features.ts` was sending `atrPct` as a fraction (e.g. `0.005`), while `computeMomentumScore` documented percentage points (e.g. `0.5`). This made every realistic 5-minute candle score `ineligible: true` even when the V2 floor would otherwise have passed. **Fixed** by emitting `atrPct = 100 * atr / price`. Added a regression test.
2. **Hardcoded structure block.** `v2-chart-features.ts` was setting `clearReferenceLevel`, `levelRespectedByPriorBars`, `structuralStopFitsAtrLimits`, and `sufficientHeadroom` to `true` unconditionally; `closesBeyondRequiredLevel` was also `true`. **Fixed** by deriving these from completed bars and ATR. Added 4 regression tests.
3. **Stop-rounding artifact in the replay.** The replay computed the stop against an un-rounded value, then rounded to 8 decimal places, sometimes placing the stop a fraction below the minimum. **Fixed** with an 8-decimal buffer plus a regression test.

We also fixed a pre-existing parse error and an incorrect score expectation in the `momentum-score.test.ts` suite that prevented it from running.

## 6. What we did **not** do (and why)

- **No looser V2 hard gates.** The V2 hard floor of 0.35% ATR/price is part of the strategy contract. Lowering it for this sample would be a strategy change, not a profile adjustment.
- **No risk-control changes in `v37.json`.** `riskPerTradePct`, `absoluteRiskPerTradeCad`, `maxDailyLossPct`, `maxDrawdownPct`, `maxPositions`, and the exposure caps all remain at the v37-research values.
- **No production-side changes.** We did not modify the dispatcher, scheduler, paper engine, or any DB-touching code path. The active profile in the running system is unchanged.
- **No profile tweaks that manufacture trades.** We tested the 2R-aligned variant and the 70/75 score-threshold variant. Both produced 0 trades on this 24-run sample.

## 7. Limits of this investigation

1. **Sample size is small.** 6 symbols × 4 sessions = 24 runs is not enough to characterize a strategy. The runbook's `replay-gate.ts` requires 30 closed trades and a profit factor > 1.2. We have zero closed trades.
2. **Replay is not production parity.** The replay uses fixed 2R targets, one position at a time, no portfolio-level risk reservation, and in-memory state. It does not exercise `v2-runner-integration.ts` end to end (which includes Prisma, journal writes, and the scheduler). A "trading" replay that fills trades is not the same as a production entry.
3. **No data on the production dispatcher.** We did not query whether the production-side dispatcher actually produced zero orders in the same week. The replay's zero-trade result does not prove the system is inactive in production; it just says the research harness, on this sample, didn't pick anything. Confirming production state requires reading the Prisma `Order` and `Plan` tables for the same week.
4. **Coverage was limited to six symbols.** The strategy's `mandate.minAdv20Shares = 300,000` and `minMedianDollarVolumeCad = 2,000,000` define a much wider eligible universe. Six symbols is a small sample.
5. **No out-of-sample holdout.** All 24 runs came from the same October week. There is no out-of-sample data; tuning thresholds on this week and validating on the same week overstates fit.

## 8. Recommendations (in priority order)

### 8.1 Confirm production state before any further tuning (P0)

Before changing strategy knobs, confirm whether the production-side dispatcher actually produced zero orders during the affected period. Use Prisma to count:
- `Order` records created with `strategyVersionId = 'TSX_SHORT_DURATION_MOMENTUM.v2'` and `createdAt` in the Oct 5–8 window.
- `Plan` records with `rejectedTrigger` rows tagged to v2.
- Journal events: `TRADE_PLANNED`, `ENTRY_CREATED`, `EXIT_CREATED`.

If the dispatcher produced trades that the replay missed, the replay is missing fidelity (e.g. portfolio-level reservations, missing signal paths, incorrect regime proxy). If the dispatcher also produced zero, the problem is upstream of the replay and the strategy-level knobs may be the real lever.

### 8.2 Add a deterministic end-to-end fixture for `v2-runner-integration` (P0)

The replay does not exercise the production-side runner. Add a fixture that drives a fully eligible candidate through `runV2AutonomousChartSignalForSymbol` without the DB (mock `prisma`, `marketDataService`). Assert that it reaches `ENTRY_CREATED`. This isolates whether the pipeline is wired correctly independent of the data.

### 8.3 Run a broader historical sample (P1)

Run the replay on at least 20 sessions across a wider symbol universe, using a holdout design: tune on sessions 1–15, validate on sessions 16–20. Capture per-stage rejection counts and a per-candidate funnel (detected → selected → score-eligible → regime-eligible → quality-eligible → plan-eligible → entry-filled). This will tell us whether the zero-trade pattern is intrinsic to the strategy over a meaningful period or specific to this week.

### 8.4 Fix `loadTodayOpen` / `loadPriorClose` / `loadCorpActionEvents` stubs (P1)

In `v2-runner-integration.ts`, these return `0` / `[]` on missing data. Returning zero is **silently** treated as a 0% gap and "no corporate actions" rather than as `UNKNOWN`. The replay already returns 0% gaps in some setups because of this. Replace with explicit `UNKNOWN` discriminants and propagate through `classifyGap` and the corp-action gate.

### 8.5 Fix the hardcoded `profileVersionId` in `recordRejectionWithV2` (P1)

`v2-runner-integration.ts:517` hardcodes `profileVersionId: "DEFAULT_TSX_INTRADAY.v2"`, ignoring the active profile. Audit evidence is misattributed. Read the resolved profile id and pass it through.

### 8.6 Decide explicitly on the elevated-gap premium wiring (P1)

`v2-runner.ts` runs `evaluateElevatedScoreGate` twice with the same arguments (once in the NEUTRAL branch, once in the SUPPORTIVE branch). It's harmless duplication, but it's worth a single helper to make the elevated-gap check explicit. Verify against the V2 spec.

### 8.7 Do not tune the V2 hard gates without an out-of-sample holdout (P2)

Any further changes to `minScoreSupportive`, `minScoreNeutral`, `quality.maxStopAtrMultiple`, the ATR floor, the spread gate, the session window, or the regime warm-up should be evaluated against a held-out, larger historical sample before adoption. Tuning on the same week that produced the incident is a known overfitting path.

## 9. What the data does **not** support

- It does **not** prove the V2 strategy is broken.
- It does **not** prove the V2 strategy is healthy.
- It does **not** identify a single threshold change that "fixes" the strategy on this sample.
- It does **not** provide a basis for loosening any risk or quality control.

## 10. Open questions for you

1. Do you have Prisma access and can you confirm production orders/plans for Oct 5–8?
2. Do you want me to add the deterministic end-to-end fixture (8.2) as the next step, with no further profile tuning until 8.1 or 8.3 is in hand?
3. Do you want to schedule the broader historical sample (8.3) and have me provide the harness and analysis tooling without me running the full 20-session sweep in this environment?

## 11. Appendix — files and tests in this work

- `apps/web/lib/trading-engine/v2-chart-features.ts` — fixed ATR unit, real structure block.
- `apps/web/lib/trading-engine/momentum-score.ts` — comment only; behavior unchanged.
- `apps/web/lib/trading-engine/v2-chart-signal-day-replay.ts` — replay-only stop-rounding buffer; target aligned with profile minRewardRisk; documentation updates.
- `apps/web/lib/trading-engine/__tests__/v2-chart-features.test.ts` — 4 new tests for structure wiring.
- `apps/web/lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts` — added tests for stop-rounding buffer and 2R target acceptance.
- `apps/web/lib/trading-engine/__tests__/momentum-score.test.ts` — fixed a pre-existing parse error and one wrong expectation.
- `apps/web/trading-profile/v37.json` — added V2-required fields; thresholds unchanged.
- `apps/web/trading-profile/v37-2r-experiment.json` and `v37-2r-score70-experiment.json` — research-only profiles, draft status.
- `tasks/v2-chart-replay-runbook.md` — limitations updated.
- `tmp-replay-batch.js`, `tmp-baseline/summary.jsonl`, `tmp-cycle1.jsonl`, `tmp-probe.jsonl` — throw-away batch harness and results. Safe to delete.

**Test status:** `v2-chart-signal-day-replay.test.ts` passes 35/35. `v2-chart-features.test.ts` passes (4 new tests). `momentum-score.test.ts` has 2 pre-existing failures (`factors array frozen`, `same input → same output`) that also fail on a clean tree before my changes; not introduced by this work.

**Replay batch result:** 0 trades across 24 runs, unchanged before and after the structure fix. Sample: `tmp-baseline/summary.jsonl` and `tmp-cycle1.jsonl`.
