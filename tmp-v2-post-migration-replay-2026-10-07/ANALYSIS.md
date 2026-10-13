# Post-migration v2 chart replay — October 7, 2026

## Execution

Fresh comparison command, from `apps/web`:

```sh
pnpm exec tsx scripts/compare-v2-replay-correctness.ts --symbols=BTO.TO,BB.TO,ATH.TO,MU.TO,WCP.TO,BTE.TO --date=2026-10-07 --balance=100000 --output=../../tmp-v2-post-migration-replay-2026-10-07
```

**12/12 fresh runs succeeded.** Source hashes were unchanged during the comparison. Both unactivated research policies used identical archived inputs within each symbol: fixed 2R baseline and tagged 2.25R alternative. Each simulation starts with CAD 100,000. Historical data was fetched from Yahoo directly; there were no account/database writes, activation or real orders.

## Results

Counts below apply to each policy separately, not the sum of both:

| Symbol | Bars | Rejected candidates | Trades |
|---|---:|---:|---:|
| BTO.TO | 78 | 13 | 0 |
| BB.TO | 78 | 12 | 0 |
| ATH.TO | 78 | 16 | 0 |
| MU.TO | 78 | 20 | 0 |
| WCP.TO | 78 | 11 | 0 |
| BTE.TO | 78 | 5 | 0 |
| Total | 468 | 77 | 0 |

Per policy: 391 NO_SIGNAL observations, 77 rejected entries, no pending entry, zero realized/unrealized P&L and commissions. Each run ends at CAD 100,000 cash/equity.

### First-blocker partition

| First recorded blocker | Count | Explanation |
|---|---:|---|
| SCORE_INELIGIBLE | 49 | Every one has measured ATR percentage points below the unchanged 0.35% floor. |
| REGIME_HOSTILE_NO_ENTRY | 4 | These have ATR above the floor (approximately 0.415–0.477%) but HOSTILE regime. |
| PLAN_INPUT_UNAVAILABLE | 20 | Early prefixes lack ATR/history required to construct a plan; no bracket is fabricated. |
| REGIME_HISTORY_INSUFFICIENT | 4 | Additional warmup candidates lack sufficient regime history. |
| Total | 77 | Mutually exclusive by first recorded reason. |

Other reasons overlap with this partition: session window 14, forced-exit cutoff 6, signal threshold 6, and above-max-ATR stop distance 6. No REWARD_RISK_BELOW_MINIMUM or STOP_DISTANCE_BELOW_MINIMUM is recorded. Early missing-plan rows include INVALID_ENTRY_STOP_TARGET as a downstream diagnostic, not an executable bracket.

BTO.TO at 13:10 Toronto remains NEUTRAL, score 74, price CAD 7.25, ATR CAD 0.013214213507516044, ATR **0.18226501389677302%**, rejected for SCORE_INELIGIBLE. Its stop is CAD 7.21375 (50 bps, about 2.7433 ATR); targets are CAD 7.3225 for 2R and CAD 7.3315625 for 2.25R. The score/regime stages after ATR ineligibility are not inferred to have passed.

## Frozen-input control

Separately reran all 12 prior v39 archived datasets/profiles using the current code, with archive-only historical responses and no network fallback. Results are retained as `*.frozen-old-input.result.json`; comparison is in `frozen-input-comparison.json`.

**All 12 have identical summaries, complete timelines and trade arrays to their prior archived results.** On frozen old inputs WCP remains at ten rejected candidates, and the total remains 76 per policy.

The fresh Yahoo intraday symbol responses changed compared with the previous archive: BTO 8 bars, BB 7, MU 3, WCP 19 and BTE 9; ATH unchanged. All stream timestamps matched, and the daily/benchmark responses matched their previous response hashes. The extra fresh WCP rejection is therefore not reproduced as a current-code change on the old inputs. Whole archive hashes also change with acquisition timestamps; the comparison above uses actual response/bar content rather than confusing archive timestamps with market-data changes.

## Interpretation and limits

Zero trades remain explainable by entry eligibility in this corpus. Account routing, reservation, migration and lifecycle repairs do not make below-floor or HOSTILE candidates eligible, and no safety threshold was lowered.

This chart replay is still a research simulator, not invocation of the persisted account-backed runner. Its bracket/precision and exit simulation differ from production structural/tick planning and chart-out handling. It does not prove every production snapshot/profile field is implemented, natural-session profitability, or partial-fill/concurrent-reconciliation correctness.

The full implementation plan is not complete. Real concurrent partial fills, historical orphan/unfunded-order and populated-upgrade safety, missing market-feature contracts, and deployed natural sandbox observation remain outstanding.
