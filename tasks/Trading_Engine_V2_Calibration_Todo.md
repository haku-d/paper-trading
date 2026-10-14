# V2 calibration checklist

Plan: `tasks/Trading_Engine_V2_Calibration_Plan.md`.

## Objective and preflight
- [x] User confirmed net performance after costs with controlled drawdown as the objective.
- [x] Audit which profile fields actually affect replay; identify state/cost/parity limitations.
- [x] Record bounded search, immutable constraints and proposed chronological split.
- [x] Review final exploratory acquisition contract before retrieval. Fixed protocol digest, universe/cost artifacts,24-combination grid and strict coverage are verified; no ranking yet. Evidence: `tasks/Trading_Engine_V2_Calibration_Acquisition_Results.md`.

## Slice1 — Decision/cost integrity
- [x] Correct regime percentage-point comparison; test above/at/below −0.30% without opening-range confounding.
- [x] Replace replay's v1 risk projection/percentage adapter with canonical v2 evaluation.
- [x] Test percentage/absolute cap boundaries and equity changes; keep planned-risk semantics distinct from realized-loss costs.
- [x] Pin explicit fees/slippage, reconcile net P&L once, and label trigger-anchored2R/fill recheck.
- [x] Run focused tests and preserve same-input comparisons. Evidence: `tasks/Trading_Engine_V2_Calibration_Slice1_Results.md`; known legacy fixture failures remain recorded.

## Slice2 — Shared account
- [x] Implement chronological shared cash, pending exposure, positions, equity and high-water mark.
- [x] Define session baseline and persistent loss locks; reset only session-scoped state.
- [x] Test cross-symbol capacity, cost/unrealized-loss halts, session transitions and symbol-order invariance. 210 tests passed across 8 focused suites; 61 shared-account tests.
- [x] Do not sum independent accounts as a portfolio result. Four frozen shared-account diagnostic runs archived; zero trades means no performance estimate. Evidence: `tasks/Trading_Engine_V2_Calibration_Slice2_Results.md`.

## Slice3 — Calibration archive
- [x] Audit point-in-time universe provenance; label exploratory fallback if historical universe unavailable. No local historical membership export found; DB contents unqueried. Current Yahoo discovery remains selected-sample research.
- [x] Check proposed split against prior experiment manifests; exclude inspected diagnostic sessions. October 5–6 holdout exposure confirmed; older research overlaps other windows. Evidence: `tasks/Trading_Engine_V2_Calibration_Dataset_Audit.md`.
- [x] Amend experimental contract: all August24–October6 historical dates are exploratory development; a new prospective holdout must be predeclared after candidate freeze, before its outcomes. Protocol: `tmp-v2-calibration-development-protocol/protocol.json`.
- [x] Archive all declared responses once with hashes and coverage failures.194 HTTP200 responses archived;0/31 full-sample eligible dates under the frozen policy, `sweepAllowed:false`. This is insufficient coverage, not zero trades.
- [x] Predeclare and execute daily-only top20 liquidity selection across all96 original names.47 eligible names; selection saved before coverage. Evidence: `tasks/Trading_Engine_V2_Calibration_Liquidity_Sample_Results.md`.
- [x] Assess fixed-sample coverage date by date without changing the original guard.21/31 dates have complete data for all20 symbols plus XIU;10 dates fail. Diagnostic permissions remain false. Evidence: `tasks/Trading_Engine_V2_Calibration_Date_Coverage_Results.md`.
- [ ] Declare and verify an incomplete-window exploratory baseline replay on the fixed21-date mask, including explicit state/cost/exclusion semantics, before any grid outcomes.
- [ ] Obtain usable fixed-sample coverage before any sweep. Seven of the selected20 names contain61 null5m rows across10 dates; original conservative full-stream policy still blocks all31 dates. Do not replace names, shrink again by coverage, impute candles or silently omit dates. Verified independent data or an explicitly amended incomplete-window contract is needed.
- [ ] Run at most24 declared combinations plus identical cost stress; deduplicate equivalent outcomes.
- [ ] Report net expectancy/profit factor/drawdown/capacity and uncertainty—not only gate passes.
- [ ] Require adequate closed trades; extend data or report insufficient evidence instead of forcing a winner.
- [ ] Freeze at most one candidate after training/validation, before holdout.

## Slice4 — Holdout and recommendation
- [ ] Evaluate frozen candidate and baseline on untouched holdout once.
- [ ] Report concentration, stress sensitivity, coverage and remaining production-parity limitations.
- [ ] Recommend retain/change/no conclusion based on evidence; do not activate or deploy.
