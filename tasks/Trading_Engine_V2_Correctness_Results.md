# Trading Engine V2 — ATR/precision and controlled R:R research

## Delivered scope

This increment implements the approved next steps from the October 7 rejection analysis. It is not a production rollout or completion of the full implementation plan. No DB/account mutations, profile activation, commits or threshold tuning were performed.

### Shared ATR/scorer contract

- `v2-chart-features.ts` now converts ATR CAD / reference CAD to **percentage points once**, multiplying by 100.
- Every signal strength uses its matching trigger close as reference; only a missing trigger falls back to executable quote price. All bar-derived features are limited to the trigger prefix. Executable bid/ask remain separate.
- Missing/invalid/zero ATR or reference remains `null`; momentum scoring rejects unavailable volatility explicitly. Gate helpers cannot pass an ineligible score.
- The **0.35% floor**, trigger-inclusive ≤20-bar RVOL denominator, hostile policy and risk limits are unchanged.
- Scorer factor/reason/evidence data is frozen. Existing scorer test syntax and function-reference determinism assertions were corrected; tests compare serializable score data and helper behavior, not identity of newly allocated closures.
- Structural/participation placeholders, session-specific VWAP resets and production snapshot completion guarantees are not solved by this slice.

### Research bracket and target policy

- `v2-replay-bracket.ts` uses Decimal arithmetic, rounds a long stop downward at eight research decimals, derives reward from the actual rounded risk, then rounds target upward.
- Quality still checks lower/upper bounds and actual next-open geometry; risk rejects use the evaluator's `REJECT` outcome. No stop is clamped to bypass an infeasible lower/upper interval.
- Eight-decimal arithmetic is **research precision**, not exchange tick-size compliance or structural production planning.
- Missing ATR produces no bracket and `PLAN_INPUT_UNAVAILABLE`, rather than a fabricated minimum-bps plan.
- Strategy §18 explicitly defines Fixed 2R baseline. Replay defaults to `--target-r=2`; explicit `--target-r=2.25` names a research alternative. Target/minimum inconsistency fails before provider fetching.
- Added two **DRAFT, unactivated** profiles: `v39-research-fixed-2r.json` and `v39-research-fixed-2_25r.json`. Historical v37/v38 and active DB configuration are untouched. Other than identity/name, only research `quality.minRewardRisk` differs from v38.
- Timeline evidence includes scorer/ATR reference and units, raw/rounded stop/distance, stop bps/multiple, achieved/required R:R, applicable score thresholds, quality evidence and evaluated/unevaluated gate status. Next-open evidence survives early bracket/risk rejections.

## Controlled historical experiment

Executed `compare-v2-replay-correctness.ts` for BTO, BB, ATH, MU, WCP and BTE on **October 7, 2026**, CAD 100,000 simulated balance per run.

The harness fetches four bounded Yahoo bar responses per symbol once, archives them before replay, validates real metadata/full-session continuity, and reuses the same archived data for both variants. It retains dataset/profile/source hashes, request timestamps/periods, full results and structured failures. Source before/after hashes matched; all **12/12** planned runs succeeded.

Classification: **fresh archived historical dataset, not exact original-incident reproduction**. The archived data is the historical client's returned bars/metadata, not its wire HTTP payload. Missing historical spreads and corporate-action facts remain simulator limitations.

Artifacts: `tmp-v39-comparison-2026-10-07/manifest.json`, per-symbol `*.dataset.json`, both variant results, and `candidate-report.json`.

| Symbol | Bars per variant | Rejected per variant | Trades, 2R | Trades, 2.25R |
|---|---:|---:|---:|---:|
| BTO.TO | 78 | 13 | 0 | 0 |
| BB.TO | 78 | 12 | 0 | 0 |
| ATH.TO | 78 | 16 | 0 | 0 |
| MU.TO | 78 | 20 | 0 | 0 |
| WCP.TO | 78 | 10 | 0 | 0 |
| BTE.TO | 78 | 5 | 0 | 0 |
| Total per variant | 468 | 76 | 0 | 0 |

Both variants have 392 NO_SIGNAL observations and 76 rejected entries; no pending entries or fills. Zero P&L, commissions and exposure.

### What was repaired, and why no natural trade followed

For each variant:

- No `REWARD_RISK_BELOW_MINIMUM` or `STOP_DISTANCE_BELOW_MINIMUM` occurs. Valid research brackets satisfy their selected policy and lower stop bound.
- **53** rejected entries have a classified regime. **49** genuinely have corrected ATR below 0.35%; the other **four** clear ATR eligibility but are HOSTILE.
- **23** rejected entries occur before regime readiness. **20** also lack ATR and therefore have no bracket. First recorded blockers partition 76 rows: PLAN_INPUT_UNAVAILABLE 20, REGIME_HISTORY_INSUFFICIENT 3, SCORE_INELIGIBLE 49, REGIME_HOSTILE_NO_ENTRY 4.
- Additional overlapping reasons: entry outside window 14; forced-exit cutoff 6; signal threshold 6; above-max-ATR 7 plus seven paired aggregate ATR-range codes.
- This remains entry ineligibility, not an observed order/fill failure. No historical risk reservation or entry fill was reached.

The earlier v38 fresh replay had 77 rejected entries, including 11 WCP rows; this fresh fetch has ten WCP rows and slightly different diagnostics. Original symbol/provider payloads were not archived, so that cross-experiment difference **cannot** be attributed solely to code fixes. The two v39 variants are controlled against identical archived data; old-v38 versus v39 is not an exact frozen-input comparison.

## BTO.TO 13:10 reproduction

On the newly archived completed prefix ending **17:10 UTC / 13:10 Toronto**, both policies produce:

| Measurement | Value |
|---|---:|
| Setup | breakout_candidate |
| Regime | NEUTRAL |
| Trigger/reference price | CAD 7.25 |
| ATR price amount | CAD 0.013214213507516044 |
| Corrected ATR percentage points | **0.18226501389677302%** |
| Required ATR floor | **0.35%** |
| Total score | 74 |
| Minimum NEUTRAL score | 80 |
| Stop price | CAD 7.21375 |
| Stop distance | CAD 0.03625 / 50 bps |
| Stop ATR multiple | approximately 2.7433 |
| Target, 2R policy | CAD 7.3225 |
| Target, 2.25R policy | CAD 7.3315625 |
| Terminal decision | REJECTED |
| Recorded reason | **SCORE_INELIGIBLE** |

The fixed units show a genuinely low-volatility candidate, not a remaining unit bug. R:R and stop checks pass. The NEUTRAL score gate is correctly marked NOT_EVALUATED because ATR ineligibility short-circuits earlier; its score would also remain below 80 unless some other legitimate feature changed. The floor was not lowered.

A 44-symbol-bar/44-benchmark-bar prefix with prior daily history is retained as the network-free regression fixture `__tests__/fixtures/v2-replay/bto-2026-10-07-1310.json`, with source archive hash/provenance. `v2-bto-frozen-prefix.test.ts` verifies both policies without signal/gate adapters, provider calls or DB access. This reproduces the **new archived dataset**, not an unavailable original incident prefix.

## Validation

- Five focused feature/scorer/bracket/replay/diagnostic suites: **181 tests passed**.
- Frozen BTO prefix: **two tests passed**.
- Broader runner/quality/risk/identity checks: **105 passed, five failed**. A separate reviewer reproduced the identical five failures using original HEAD source/tests through an in-memory loader: two scorer threshold fixtures actually score 94, one equality assertion compares fresh function references, one runner freezing expectation is unmet by original source, and one daily-loss fixture does not reach the default ceiling. No introduced regression was identified; these tests were not silently changed.
- Full `tsc --noEmit` remains red on existing repository typing issues, including Prisma test mocks and v2 repository/integration schema contracts. No diagnostics were reported in the new correctness slice's feature/scorer/replay/bracket/CLI files or their inspected tests; log retained in the comparison directory.
- `git diff --check` passed. No production build was run because the build script deploys migrations/seeds.

## Remaining work

1. Preserve this floor/policy evidence; extend natural observations without interpreting inactivity as failure or relaxing safety limits.
2. Repair repository v2 schema preservation and scheduled routing before claiming production v2 selection.
3. Replace structural/participation placeholders and unify production plan/quality/risk/persistence with valid tick-size policy and immutable market snapshots.
4. Resolve missing corporate-action/regime/gap inputs and profile-field consumption.
5. Prove a fully eligible fixture through the **real sandbox lifecycle**, including reservations, retries/concurrency, fills, protection and exits. Replay's real in-memory gates/fills are not that proof.
