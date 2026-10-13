# IVN.TO — October 9, 2026 v2 chart replay

## Result

Both unchanged unactivated v39 research policies (fixed 2R baseline and tagged 2.25R alternative) completed successfully on identical archived historical inputs.

Per policy: **78 five-minute bars, 12 rejected candidates, zero accepted entries, zero trades, no pending entry**. CAD 100,000 ending cash/equity; zero P&L and commissions. Source hashes matched before/after execution.

Command from `apps/web`:

```sh
pnpm exec tsx scripts/compare-v2-replay-correctness.ts --symbols=IVN.TO --date=2026-10-09 --balance=100000 --output=../../tmp-v2-ivn-replay-2026-10-09
```

## First-blocker partition

| First recorded blocker | Count |
|---|---:|
| SCORE_INELIGIBLE — measured ATR below 0.35% | 6 |
| REGIME_HISTORY_INSUFFICIENT | 3 |
| PLAN_INPUT_UNAVAILABLE — early ATR/history missing | 2 |
| ELEVATED_GAP_GATE_FAILED | 1 |
| Total | 12 |

Three late observations also fail the entry window; overlapping reasons are not additional candidates.

## Notable candidates (Toronto observation times)

- **11:05:** breakout candidate, score **88**, price CAD **11.72**, ATR **0.3992%**. ATR clears the floor, but the benchmark regime is still unready. Rejected for REGIME_HISTORY_INSUFFICIENT; downstream gates were not established as passing.
- **11:55:** price CAD **11.695**, ATR **0.4214%**, SUPPORTIVE regime, score **68**. The opening gap is **+3.0466%**, classified ELEVATED. The elevated gate requires **80** (SUPPORTIVE minimum 75 + 5), so it rejects. Score 68 also falls below the ordinary supportive minimum of 75; removing only the gap premium would not make this candidate eligible.
- Later six candidate observations have ATR between **0.1898% and 0.3155%**, below the unchanged **0.35%** eligibility floor.

The early high-scoring candidate and later supportive regime do not coincide as a fully eligible entry in the observed timeline. There is no recorded next-open fill or account execution failure: the replay never accepts an entry.

## Limits and safety

This is the existing research simulator, not invocation of the account-backed production runner. Historical spread/corporate-action and structural/tick-policy limitations remain. No threshold changes, active-profile changes, database writes or real orders. Full datasets, metadata, profiles, hashes, timeline and manifest are retained in this directory.
