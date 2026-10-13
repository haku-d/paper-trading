# V2 calibration — dataset provenance and split audit

## Decision

**Do not use the originally proposed chronological split as independent validation/holdout.** October 5–6 have retained evaluation results, and older research overlaps other proposed periods. Missing run manifests do not establish that those periods are untouched.

This read-only audit inspected local scripts, documents and artifacts. It did not query application DB contents, fetch provider data, run old research harnesses, inspect new calibration outcomes or change active profiles. Synthetic test dates were not counted as natural historical evaluation exposure.

## Split contamination evidence

| Evidence | Proposed split affected | What is established |
|---|---|---|
| `tmp-baseline/summary.jsonl`, first 12 rows | Holdout October 5–6 | Six symbols on each day, successful process exits, 78 bars, rejection counts and zero trades: these sessions have been inspected. Exact original profiles/code/input hashes are missing. |
| `docs/v2-no-trade-investigation-report.md` | Holdout October 5–6 | Prior outcome interpretation and engine-policy experiments. `tasks/Trading_Engine_V2_Baseline.md` documents inconsistencies between some report claims and retained JSONL; do not repeat the unsupported claims as verified experiments. |
| `apps/web/scripts/run-v36-60d.ts`, lines 253–274 | Training September 15–18; validation September 21–25; holdout September 28–October 2 | Retained v33/v34 comparison claims for September 15–October 2: 79/55 trades, CAD66.42/92.90 net, 30/50bps stops. Raw run receipts were not located; these are documented prior outcome claims, not independently reproduced results. |
| `apps/web/scripts/run-v36-60d.ts`, configured August 4–October 2 run | All training/validation; most holdout | Natural historical replay harness exists. Its execution is unverified; absence of its named output log does not certify clean dates. |
| `tmp-broad-replay-validation.ts`, September 1–4, 8–11, 14–16 | Training | Real-provider comparison harness exists; execution is unverified. |
| `apps/web/scripts/apply-profile-recalibration.ts`, September 14 observations | Training | Outcome-informed policy changes are documented; whether the observations were replay or live/paper is not established. |

The retained October 7/9 v2 manifests are outside the proposed split and remain diagnostics. Prior daily bars used only as indicator history do not by themselves mean each daily session was evaluated for entries.

Classification:

- **Training August 24–September 18:** development exposure and overlapping research; exact completed coverage unknown.
- **Validation September 21–25:** clean status unproved due to overlapping prior-result claims.
- **Holdout September 28–October 6:** definitively not untouched on October 5–6; older claims overlap its earlier portion.

Older engine versions and zero trades do not erase contamination. Especially avoid presenting the repeated 30/50bps comparison as a new independent discovery.

## Universe provenance

`tmp-v2-market-scan-2026-10-07/universe.json` explicitly labels its 96-symbol list `CURRENT_DISCOVERY_LIST_NOT_POINT_IN_TIME_OCT7_UNIVERSE`. Its recorded discovery timestamp is October 13; that is artifact provenance, not a newly verified wall-clock claim. The replay manifest labels the sample accordingly.

`apps/web/lib/market-data/yahoo-finance.ts` obtains current `most_actives_ca`/`day_gainers_ca` lists, without a historical as-of input. Current activity lists applied backward are selected/survivorship-biased and not complete historical exchange membership. Historical ADV filtering cannot recover omitted names.

`apps/web/lib/trading-engine/universe-snapshot.ts` and the universe-persistence migration provide timestamped membership storage capability, **not evidence of historical population**. No local point-in-time universe export for the proposed windows was found. Database contents remain unknown and were deliberately not queried.

Absent a dated historical listing/export, backward scans must be labelled **exploratory, conditional on a selected sample**, never whole-market or independent strategy validation. Missing historical spreads/corporate actions remain limitations, not certified zero-event inputs.

## Retrieval feasibility

The Yahoo adapter supports explicit historical periods but does not certify a retention window. Repository guidance in `tasks/backtesting-plan.md` describes approximately 60 days for 5m candles; `historical-replay.ts` warns actual returned coverage may be shorter. August 24 is approximately 49 calendar days before October 12, so nominal retention is not proof of availability. No fresh request was made in this audit.

The adapter uses fresh/no-store requests and may skip null OHLC candles or map missing volume to zero. Successful fetches are not complete-session certificates. Never switch to 15m/1h silently to evade a 5m data limit.

## Required acquisition contract

Before any calibration ranking, save an experiment manifest declaring:

1. **Research classification:** historical selected-sample development or point-in-time-universe research, with dated source, retrieval/as-of timestamps and membership rules. Do not select symbols by later gate passes or profitability.
2. **Access policy:** exposed historical dates are development data. No original-window independent-validation claim. A genuinely new holdout must begin after implementation and candidate freeze; its dates and contemporaneous universe capture must be declared before outcomes are viewed. Exact future dates cannot be frozen honestly before the candidate-freeze date exists.
3. **Sessions:** actual XTSE calendar, full aligned 5m session coverage for every participating symbol and benchmark; prior daily history available before session open. Require correct symbol/CAD/Toronto metadata and sufficient indicator history. Record attempted symbols/sessions, failures, exclusions and reasons; never turn missing data into a zero-trade success.
4. **Immutable acquisition:** archive each response once with request bounds, response metadata, raw returned bars, timestamps, retrieval times and SHA256. Archive XIU once per date, forbid variant-specific refetch and live fallback, use exclusive artifact writes. Audit duplicate/extra candles without modifying old archives. Preserve provider failures and report reduced coverage.
5. **Execution assumptions:** single shared account, trigger-anchored2R/fill recheck, fees max(CAD1, CAD0.005/share), market slippage5/10bps, exact-limit targets, conservative intrabar ambiguity, no fabricated spreads or corporate-event certainty.
6. **Search/selection:** retain the declared maximum24 parameter combinations and stress scenario, deduplicate equivalent economic outcomes, preserve all frozen gates/caps. Require adequate closed-trade evidence, net expectancy/PF and marked drawdown; no zero-trade winner. Separate entry-cap violations from later market-driven exposure drift.
7. **Holdout protection:** do not replay, rank or inspect holdout trade/equity outcomes during tuning. Only a frozen candidate and baseline receive one holdout evaluation. Coverage checks must not expose trading outcomes; retuning consumes the holdout.

## Safe next step

Continue retrospective work only as **exploratory development** on a fixed declared sample, or obtain an approved point-in-time membership export before claiming historical validation. Plan a new prospective holdout after the candidate is frozen, using contemporaneously captured universe membership. This is a change to the original experimental contract and must be explicit, not a silent replacement of dates.

The bounded sweep and independent holdout recommendation remain pending. No data-driven best-profile claim is justified by the completed diagnostic slice.
