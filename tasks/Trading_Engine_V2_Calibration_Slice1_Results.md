# V2 calibration — Slice 1 decision/cost prerequisites

## Status

Started the approved profile-calibration plan. Implemented the first correctness/risk/cost slice; **no parameter ranking or best-profile claim yet**. Shared-account replay remains the next prerequisite for controlled portfolio-drawdown comparisons.

No active profile changes, deployment, commits, application database access or new historical-market fetches. Existing archives and drafts are preserved. Configured score thresholds, EMA periods, risk caps, ATR floor0.35%, gap premium and trigger-anchored fixed2R policy were not tuned in this slice.

## Delivered changes

### Regime percentage units

`apps/web/lib/trading-engine/market-regime.ts` now treats configured `negativeSessionChangePct=-0.3` as **−0.30%**, not −30%. Decimal price-delta comparison preserves strict-below behavior: exact equality is not hostile, just-below is. The independent opening-range hostile condition is unchanged.

The diagnostic `inputs.sessionChangePct` remains a fraction for compatibility, while human-readable threshold text correctly says −0.30%. This shared module affects replay and production callers: future classifications may become HOSTILE when the trend/VWAP conditions coincide with declines below −0.30%, strengthening the intended entry protection.

Fifteen new unit cases cover default/custom boundaries, numerical equality, diagnostics and independent conditions. The bug was reproduced before the fix.

### Canonical v2 risk

`apps/web/lib/trading-engine/v2-chart-signal-day-replay.ts` now passes the actual validated v2 profile to risk, quality and daily-liquidity evaluators. Removed the v1 schema retag and bespoke percentage adapter.

The old adapter attempted to impose the CAD cap through a reduced percentage while flat; this was not evidence that CAD15 had simply been ignored. The new path uses canonical Decimal evaluation of `min(percentage budget, absolute CAD cap)` and preserves exact profile settings.

Regression coverage includes CAD15/nondefault caps, percentage-bound sizing, whole-share borders, direct canonical quantity parity and immutable profile snapshots. New two-trade tests prove percentage-bound budgets change with net account equity after a win or loss:

| First result | Second flat equity | Recomputed 0.1% budget | Canonical/replay second quantity |
|---|---:|---:|---:|
| Win, net CAD22.20 | CAD10022.20 | CAD10.0222 | 200 |
| Loss, net CAD−14.43 | CAD9985.57 | CAD9.98557 | 199 |

Planned entry-to-stop risk is not an all-in realized-loss guarantee after fees, gaps or exit slippage.

### Explicit costs and affordable fills

Replay `run.costPolicy` now records effective slippage, minimum/per-share commissions, combined spread/impact proxy, exact-limit target fills, trigger-anchored bracket/fill-recheck semantics and already-net realized P&L.

Existing fee defaults are unchanged. Missing commissions remain explicitly recorded as zero; they are not advertised as verified broker fees. The declared future calibration scenarios are archived in `tmp-v2-calibration-prerequisites/cost-policy.json`: 5/10bps market-fill slippage, CAD0.005/share with CAD1 minimum per fill. These are research assumptions, not active broker settings. Frozen diagnostic runs retained their original fee settings.

Corrected fee affordability to use `max(minimum, per-share)` rather than their sum, then check the actual four-decimal rounded charge before debiting. Review reproduced a tiny cash-overdraft boundary; the final check reduces shares by the necessary ceiling and recomputes fees without an unbounded decrement loop. Tests verify CAD103.3000 buys9 shares, while CAD103.30002 buys10 at the exact fee-rounded boundary. Zero-quantity rejection charges no commission.

## Frozen diagnostics

Replayed **14 jobs** from existing archives only: six October7 symbols under both2R/2.25R policies, plus IVN October9 with the20-bar and6-bar profiles. Matching request periods were required; network fallback was forbidden. No holdout or training-period outcomes were inspected.

- Every replay completed, with zero filled trades as before.
- Regime labels and candidate decisions are unchanged across the October7 frozen corpus and the corrected six-bar IVN run.
- One IVN baseline rejection reason differs from its older archive due to the already-implemented independent gap/base-gate ordering correction.
- Effective cost metadata is now explicit in every result.

Artifacts and hashes: `tmp-v2-calibration-prerequisites/frozen-comparison.json` and per-job results. These no-trade diagnostics establish no expectancy, profitability or calibrated-profile improvement.

## Validation

- Owned replay suite: **51 tests passed**, including risk/cost/equity/rounding regressions.
- Final green focused run: **134 tests passed across six suites** (replay, independent gap gates, v2 integration/diagnostics, mocked sandbox lifecycle and frozen BTO prefix).
- A preceding combined run including the full regime suite yielded **194 passed / 2 failed** before the final two equity tests were added. Both failures are pre-existing EMA tests using `flatBars()` without a `close` property (`market-regime.test.ts:504,509`). The15 new regime cases pass; these fixture failures were not hidden or changed.
- The older runner suite still has its four independently documented unrelated fixture/equality/freezing failures.
- Changed production-file diagnostics and `git diff --check`: clean. No production build was run because its script deploys migrations/seeds.
- Independent review found the rounded-fee issue, which was fixed and re-reviewed with no remaining Slice1 blocker.

## Next slice

Build a deterministic chronological **shared-account** replay: carry cash, pending allocations, positions and high-water mark across symbols/sessions; implement declared marked-equity daily halts; verify cross-symbol capacity, session resets and symbol-order invariance. Do not aggregate independent symbol accounts into a portfolio result.

Only afterward archive the declared calibration dataset, audit universe/split provenance, run the bounded24-variant search, freeze a candidate and evaluate untouched holdout. Historical/production-parity limitations remain separate release requirements.
