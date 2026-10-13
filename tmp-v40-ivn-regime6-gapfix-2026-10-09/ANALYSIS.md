# Independent elevated-gap enforcement — IVN October 9

## Fix

`apps/web/lib/trading-engine/v2-runner.ts` now evaluates:

1. Corporate-action/excluded-gap/ATR eligibility gates.
2. The base regime score gate (HOSTILE always blocks).
3. After a successful base regime gate, the independent ELEVATED-gap score requirement: SUPPORTIVE minimum + 5.

Both SUPPORTIVE and NEUTRAL must satisfy both applicable thresholds. The old code checked the elevated premium only inside the base-failure branch, allowing SUPPORTIVE scores 75–79 through an intended minimum of 80. It also misleadingly labeled lower base scores as elevated-gap failures. No threshold or profile setting changed in this fix. Replay and account-backed v2 integration share this function.

## Why score 63 is rejected despite SUPPORTIVE regime

At IVN's 10:45 Toronto observation, the six-bar research profile now permits market classification. XIU.TO classifies SUPPORTIVE, but the candidate's own momentum score remains 63:

| Component | Points |
|---|---:|
| Volatility | 8 |
| Relative volume | 0 |
| Trend alignment | 15 |
| Structure quality | 20 |
| Trigger quality | 10 |
| Execution quality | 10 |
| Total | 63 |

ATR is approximately 0.4900%, above the hard 0.35% floor, but it falls in the scorer's 8-point volatility band. Relative volume does not contribute points. Some structure/participation inputs remain existing placeholders, so this score breakdown is implementation evidence, not proof of calibrated predictive quality.

SUPPORTIVE is the benchmark state, not a candidate approval. The profile still requires **75** in a supportive regime. IVN's **+3.0466%** opening gap is ELEVATED, requiring **80** (75 + 5) if the base gate passes.

- `63 < 75`: base gate fails.
- `63 < 80`: would also miss the elevated requirement, but that later gate is not evaluated after base failure.
- Correct first reason is now **REGIME_GATE_FAILED**, replacing the old misleading ELEVATED_GAP_GATE_FAILED.

The earlier hypothetical score-60 change was never applied.

## Controlled replay

Used exactly the frozen IVN October 9 inputs and the same v40 six-bar profile, with no network fallback. Source dataset SHA-256: `b3784d7bc9ce8b5a3bccf9a050033068330fb00b6b287e1fd227205b6ca98ea4`.

| Toronto time | Corrected behavior |
|---|---|
| 10:45 | Score 63, SUPPORTIVE; REGIME_GATE_FAILED |
| 10:50 | Score 76 clears base 75 but misses elevated 80; ELEVATED_GAP_GATE_FAILED, no pending entry |
| 10:55 | No attempted fill of the now-rejected 10:50 candidate |
| 11:05 | Score 88 still reaches ENTRY_PENDING |
| 11:10 | Its next-open bracket still fails STOP_DISTANCE_BELOW_MINIMUM; no fill |
| 11:55 | Score 68 fails base 75; reason corrected to REGIME_GATE_FAILED |

Final summary remains 78 bars, 12 rejected observations, **zero filled trades**, no pending entry and CAD 100,000 ending equity. The fix eliminates a wrongly accepted intermediate candidate; it does not manufacture new trades.

Artifacts: `IVN.TO.result.json`, `comparison.json`, `profile.json`. Prior results were preserved in the earlier archive.

## Validation

- New pure gate tests first produced **13 failures / 22 passes** against old behavior, then all **35 passed** after the fix.
- Coverage uses the real scorer and verified exact scores for default/custom thresholds, both allowed regimes, HOSTILE, elevated-band endpoints and ATR ineligibility.
- Updated the related replay fixture to pass its base score exactly and fail only the independent premium, rather than expecting a later-gate reason for a base failure.
- Final focused run: **120 passed across six suites** (new gates, replay, v2 integration/diagnostics, sandbox lifecycle and frozen BTO prefix).
- Independent code review found no correctness issue; v2-runner file diagnostics and diff whitespace check passed.
- A broader run including the older `v2-runner.test.ts` exposed its four previously documented failures: two score fixtures incorrectly assume ~78 while scoring 94, function-reference equality, and an unmet outer-decision freezing expectation. They were not changed or hidden by this focused fix.

No activation, real account/database writes, network fetch, deployment or commits. Six-bar readiness and all price/liquidity/risk/stop/R:R thresholds remain unchanged. Research replay is not production execution-parity evidence.
