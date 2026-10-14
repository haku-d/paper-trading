# PAE research controls and frozen-intent stresses

Implements all three research-control selectors from v1.2: random offset after a pressure-qualified frozen base, support rejection without a pressure prerequisite, and ordinary breakout without pressure/base qualification. It also reports fixed zero/one/two-tick entry and two-tick market-exit execution scenarios. These are **independent opportunity studies**, not reoptimized shared-account portfolio curves or statistical promotion verdicts.

`controlSoftwareCompleted` is true. Matched regime/sector/liquidity stratification, block bootstraps, candidate selection and guarded final testing remain separate work; full comparative evidence is not validated. `controlsCompleted`, `portfolioStressCompleted`, `finalTestEvaluated`, `promotionEligible` and `executionAuthorized` remain false.

## Run

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-experiments.ts --input=docs/pae-experiments.synthetic.example.json
pnpm exec tsx scripts/replay-pae-experiments.ts --help
pnpm exec vitest run lib/trading-engine/__tests__/pae- --maxWorkers=2 --testTimeout=30000
```

The **SYNTHETIC** example supplies a full session, one-tick baseline slippage, explicit zero fees and quotes for all six post-base slots. Its seed is a fixed declared string; it is not searched for profitable outcomes. The baseline admits 63 shares at limit `98.71`, stop `98.55` and target `99` and closes for CAD `18.27`. Zero-tick entry can improve the fill to `98.70`; two-tick entry exceeds the unchanged cap and produces `NO_EXECUTION`. Limit-target fills stay at the target even in the two-tick market-exit case. Synthetic results test wiring and invariants, not tradability or edge.

The CLI accepts one ordinary local UTF-8 regular file up to 32 MiB with the existing no-link/network/device policy. Operators must ensure local mounts and prevent concurrent path replacement. It opens no filename embedded in the JSON. Output is one JSON document containing exact input-byte SHA256 and the experiment report.

Exit codes: `0` valid descriptive report/help, including sparse/no execution or missing quote coverage; `1` invalid arguments; `2` file/JSON/schema failure or detected admission/execution/candle-data corruption. For observed data failures, the report and earlier fills/exposure are retained. A detector or signal data cancellation, or a current-session audited defect other than a missing bar, returns `2`; an incomplete trailing history without a detector cancellation can remain a valid pending/inconclusive report. Always inspect audits, limitations and unresolved exposure regardless of the exit code.

## Input: `pae-experiments.v1`

```json
{
  "version": "pae-experiments.v1",
  "registration": {
    "id": "predeclared-experiment-id",
    "registeredAt": 1767225600,
    "randomOffsetSeed": "predeclared-fixed-seed"
  },
  "baseline": {}
}
```

`baseline` is the complete `pae-research.v1` envelope documented in `pae-research-replay.md`, not an empty object or caller-provided plans. Supply its history, quote streams, candidate, cash, fee/policy configuration, ticks, execution options, declared manifest and split dates.

- Baseline entry **and** exit slippage must each be one tick. These are explicit benchmark choices, not measured broker evidence. Fees remain explicit and may be zero; slippage zero does not mean fees zero, or vice versa.
- Registration ID/time and seed are mandatory. Registration must precede development start. This consistency check cannot prove authentic preregistration, immutable configuration or an untouched dataset. Do not use credentials as seeds or manifest fields.
- DEVELOPMENT/VALIDATION only. Later-stage bar outcomes are withheld before adaptation; FINAL requests are rejected. Prior sessions may supply causal B references. Final data should remain physically isolated pending the later approved final-test workflow.
- At most 200 evaluated symbol-sessions and 40,000 submitted quote rows, including future rows. Existing history/stream/schema bounds also apply. The workload is fixed and fail-closed; no sample or tick scenario is silently dropped.

## Random-offset control

1. Use the same detector mode and pressure/base criteria as the declared baseline. Freeze the earliest passing base; there is no re-base.
2. At `base.decisionTime`, draw an integer 1..6. The key is JSON serialization of:
   ```text
   ["pae-random-offset.v1", seed, symbol, sessionDate, base.endTime, block]
   ```
   Hash with SHA-256. Inspect digest bytes in order; reject values >=252, otherwise use `byte % 6 + 1`. Accepted bytes give exactly 42 values per offset. If every byte is rejected, hash the next block, bounded to blocks 0..15; exhaustion fails instead of selecting a fallback.
3. The key excludes prices, volume, future bars/quotes/P&L, candidate variant and detector mode. Identical frozen bases therefore share the same draw across R/B and immediate/delayed modes, and data beyond the draw cannot change it. Record algorithm, seed, digest, block/byte index, offset, draw time and chosen bar boundary.
4. Validate all contiguous completed post-base bars through the selected boundary. Close below the frozen base low invalidates **before** selection. Bad/missing/order/quality/OHLC data cancels when established; incomplete/unpublished trailing prefixes remain pending. An offset beyond an observed early close yields no signal. Never reroll, move to a different bar, or search for better quotes after a failed offset.
5. If the selected candle was already observable at or before the draw's recorded decision time, record `OFFSET_ALREADY_OBSERVABLE_AT_DRAW` and cancel the control. Do not claim an ex-ante randomized choice for already-known outcomes.
6. Bypass only candle-selection conditions: R's support/recovery candle tests and B's expansion/close-location/normalized-volume candle tests. B control uses a null volume baseline—not an invented mean or zero-volume fallback. Generic candle validity, causal eligibility, invalidation and the downstream admission/price/cost/risk rules remain.
7. R ceiling remains frozen base low +60% of width. B ceiling uses the chosen candle's close ×1.002; the observed admission ask must still exceed base high. The ordinary five-second submission and signal-boundary holding deadlines, tick rounding, fee-aware sizing, stop/target construction and execution model remain unchanged.

This is a **conditional timing control**, not a test of whether pressure/base qualification matters. Preserve exclusion rates and unavailable inputs. A random-control trade where baseline B lacked normalized-volume history does not establish matched-data superiority.

## Support rejection without pressure (`NO_PRESSURE_SUPPORT`)

Applicable only to a declared **PAE-R** baseline. Removing pressure means no pressure prerequisite, **not** excluding sessions where pressure occurred.

- Scan six-bar candidate bases completing **10:00–13:30 Toronto**, requiring the immediately preceding six reference bars. Early candidates without all references are recorded as ineligible.
- Require positive width, width/high ≤0.007, base mean volume ≤0.75 of reference mean volume, and base low ≥0.998 of the reference minimum low. The canonical base evaluator is shared with the pressure detector.
- Freeze the **earliest** qualifying base, then apply the canonical R candle tests within its next six bars: low ≤base low +0.25×width and close ≥base low +0.40×width. Close below the frozen low invalidates before selection; equality is allowed. No re-base or replacement after a failed admission.

## Ordinary breakout (`ORDINARY_BREAKOUT`)

Applicable only to a declared **PAE-B** baseline.

- Scan candidate signal bars completing **10:00–14:00 Toronto**. Each range consists of the **six immediately preceding completed bars**, excluding the candidate candle.
- Require positive range width only. Do **not** require pressure, narrow width, volume contraction or restricted low extension.
- Apply canonical B candle tests: close >range high×1.0005, volume ≥1.5×the exact preceding-20-session same-slot mean, positive candle range and close location ≥0.75. The declared 20 dates are mandatory; no older-date or missing-volume substitution.
- A close below a rolling candidate's low invalidates that candidate, not an absent frozen setup. Continue scanning until the **first qualifying signal**, then freeze its range. Quote/economic rejection cannot select a later signal.
- A range wider than 0.7% is permitted, but ask >range high, stop distance ≤1%, fee-aware net reward/risk and all shared sizing/admission rules still apply.

Both controls replay candle evidence by `max(endTime + 1, receivedTime)` and preserve publication order for simultaneous evidence. A late prerequisite cannot overwrite an already-established gap cancellation or create a setup after termination. Dirty candles, gaps, invalidation, early closes, exclusions and missing market data remain visible. Quote-independent setup rejection is resolved before later malformed quote data can mask it.

## Research-origin admission and reports

Controlled entries use explicit `pae-research-controls.v1` version and origin contracts. `planPaeControlEntry`, `preparePaeControlResearchAdmission` and `simulatePaeControlExecution` share the baseline economic/execution core, with origin-specific setup validation. Plans stamp `researchOrigin` and `controlVersion` into their identity/configuration hashes. Baseline APIs reject those fields and retain their original width/timing checks and hash identities; there is no public bypass flag or live permission.

The report's `controls` array contains both origins. Each is `EVALUATED` only for its matching R/B baseline; the irrelevant control is `NOT_APPLICABLE` with empty sessions and null summary/comparison, not fabricated zero evidence. Sessions contain independent `control` selection results, not invented pressure detector results. Summaries report `qualifiedLevelWindows`, not pressure events or pressure-qualified bases. Each applicable comparison counts both-filled, baseline-only, control-only and neither-filled sessions. Existing `randomOffset` and its top-level `comparison` remain available.

Fees are explicit, configurable and may be **zero**. Both sides of each comparison use the same supplied fee schedule, ticks, execution assumptions and isolated starting capital. Configuration fingerprints include control version, origins and applicable variants. No automatic winner or promotion decision is produced.

## Frozen-intent execution matrix

Only baseline **admitted** plans enter the stress sample, including plans whose baseline IOC ultimately does not fill. Non-admitted/no-signal sessions remain in the full baseline/control reports and cohort table, not invented stress intents.

| Scenario | Entry adverse ticks | Stop/time/recovery/emergency adverse exit ticks |
|---|---:|---:|
| ENTRY_ZERO_TICKS | 0 | 1 |
| ENTRY_ONE_TICK | 1 | 1 |
| ENTRY_TWO_TICKS | 2 | 1 |
| EXIT_TWO_TICKS | 1 | 2 |

For every intent, retain the actual first-quote preparation snapshot, config/fees, intended q, L/S/T, submission/holding deadlines, quotes and non-slippage execution options. Reconstruct and verify the complete plan before replay, then verify its equality in every scenario. Do not resize, widen the cap, retarget or change tariffs to recover fills. A higher execution ask above L is unfilled—not clipped to L or chased at another quote.

Stress samples reject repeated research opportunities independently of account labels. Only one detector/variant candidate can contribute to a sample; pooling different candidates or reruns cannot manufacture enough executed trades. Original attempt-key and reconstructed-plan validation also remain.

The scenarios share the existing simulator's quantity-sensitive fees, partial-fill economics/recovery, source-update liquidity consumption, acknowledged limit targets, gap stops, deadlines and unresolved-position handling. Market-exit ticks **do not** price a target limit below T: targets retain their conservative T execution rule. Queue/routing uncertainty needs separate validation; attractive target-only stress results do not prove liquidity.

Original reserved risk and positive actual-filled all-stop risk remain reported separately. Filled-position 1R is frozen after each scenario's IOC at that scenario's actual entry/quantity and the unchanged planned stop allowance. Two-tick actual exit losses may exceed that denominator. Mixed-exit tickets and recovery losses remain in P&L; missing/nonpositive denominators never become invented R.

These results are conditional independent executions of fixed baseline intents. They do not recompute subsequent shared-account admission, global marked-risk actions or portfolio cash reuse under counterfactual fills/losses. `portfolioStressCompleted` stays false.

### Execution status

- Zero filled trades: **NO_EXECUTION**, with null completed expectancy—not positive evidence.
- Nonzero but <30 executed trades or <20 distinct executed session dates: **INCONCLUSIVE_EXECUTION**.
- Enough execution counts but unresolved/data-limited results or missing completed R denominators: **INCONCLUSIVE_DATA**.
- Otherwise: **DESCRIPTIVE_EXECUTION**. This means adequate counts for descriptive reporting, not profitability, confidence, RETAIN or live approval.

Sparse-count classification precedes data flags; full data diagnostics are still retained. Session counts include any filled exposure, while completed expectancy excludes unresolved trades and retains flat filled losses even after later corruption. Favorable zero-tick entry and different partial quantities may legitimately change actual-fill fees/economics; the tariff and intended plan do not change.

## Cohorts and comparison

The report classifies each selected symbol-session as immediate-qualified, delayed-only, neither-qualified, pending or data-unavailable. Causally relevant audited defects (including an opening-price mismatch) are separated from valid unqualified observations. Relevance uses actual detector decision/closure availability; later irrelevant audit defects do not rewrite an established cohort, but remain in the whole-session audit and data-limited counts.

Baseline and control use the same declared session universe and separate isolated capital. The comparison table counts both-filled, baseline-only, control-only and neither-filled sessions. Different selected times, data/quote feasibility and executed populations are **not matched causal evidence**. No automatic winner, superiority test, regime label or deployment candidate is chosen.

## Open work and safety gates

Next research work: preregistered cohort/regime/sector/liquidity comparisons, shared-account counterfactual stress reconciliation, MAE/MFE/concentration, block-bootstrap evidence and candidate-selected untouched final testing. The three selectors are software-complete; synthetic test counts do not clear comparative evidence gates.

Real data eligibility/provenance, the 50-session manual audit, measured broker timing/tariffs/ticks, paper/broker adapters, failure drills and explicit live approval remain open. All output is research-only; no orders or account writes occur.
