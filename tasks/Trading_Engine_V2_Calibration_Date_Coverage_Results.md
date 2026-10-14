# V2 calibration — date-local coverage diagnostic

## Outcome

For the **unchanged prior-liquidity20-symbol sample**, **21 of31 scheduled XTSE sessions pass date-local completeness** for every selected symbol and XIU. Ten sessions fail because of the61 already identified null intraday candles. This turns the prior null-row count into a validated date-local matrix; it is not a replay or performance result.

The original conservative full-stream coverage artifacts and full-window sweep guard remain unchanged. The new report explicitly records **`replayAllowed:false` and `sweepAllowed:false`**, regardless of diagnostic completeness. No missing candle was skipped within an assessed session, repaired, interpolated, or filled with fabricated zero-volume data. No symbol was dropped or replaced.

## Validation contract

- Fixed20 names from the pinned prior-liquidity selection; all31 originally scheduled exchange dates retained.
- Actual XTSE open/close grid, including early-close handling; exactly contiguous aligned5m bars through session close.
- Actual OHLCV validity using the shared chart validator, matching CAD/Toronto metadata and correct symbol/interval.
- Immediately preceding20 actual daily XTSE dates per symbol and50 for XIU, with valid ordered unique candles. Current/future daily values outside the required window do not determine eligibility.
- Unclassifiable timestamps, global intraday duplicate/order corruption, missing arrays, provider failures and metadata failures fail closed. No raw rows are sorted, merged or repaired.
- A null/invalid OHLCV row with a valid timestamp affects its date rather than poisoning unrelated dates. Existing archived whole-stream `validationError` may be diagnostically re-evaluated only when `error:null` and the raw array is preserved; provider errors are never bypassed.
- Every eligible date has all20 symbols plus the benchmark. No varying daily universe.

This is a separately labelled diagnostic—not an in-place relaxation of the original coverage policy or a claim that excluded dates would have had no trades.

## Complete dates

All20 symbols and XIU pass on:

- **September:**1,2,3,4,8,9,10,11,14,15,16,18,22,23,24,25,28,29.
- **October:**2,5,6.

## Excluded dates

| Date | Failing selected symbol(s) | Invalid5m rows |
|---|---|---:|
| August24 |LUN.TO |1 |
| August25 |TA.TO |1 |
| August26 |OGC.TO |1 |
| August27 |BTO.TO |1 |
| August28 |OTEX.TO |1 |
| August31 |RCI-B.TO, OGC.TO |2 |
| September17 |OTEX.TO |1 |
| September21 |OTEX.TO |1 |
| September30 |FM.TO |51 |
| October1 |OGC.TO |1 |

Date-local matrix:

- **620 symbol/date rows**,609 complete and11 incomplete.
- **31 benchmark/date rows**,all complete.
- **21/31 full-sample dates**,approximately67.7% of the scheduled window.
-61 invalid intraday rows; no additional daily-history or benchmark blocker in this sample.
- No source drift detected.

The51 FM null rows are missing/invalid provider evidence; this audit does not diagnose a halt or any other market-event cause.

## Implementation and archive

Added only:

- `apps/web/lib/trading-engine/v2-calibration-date-coverage.ts`: pure date-local diagnostic, calendar/price/metadata checks and detailed evidence for missing/invalid/unexpected times.
- `apps/web/lib/trading-engine/__tests__/v2-calibration-date-coverage.test.ts`:60 tests covering localized gaps, timestamp corruption, metadata, daily-window invariance, calendar boundaries, fixed universe and offline workflow integrity.
- `apps/web/scripts/audit-v2-calibration-date-coverage.ts`: offline hash-pinned audit, exclusive protected new-root output, same-buffer verification/parsing, source identity and declaration-before-audit ordering.

Archive: `tmp-v2-calibration-date-local-coverage/` contains declaration, full report and manifest. Only42 selected-symbol/benchmark stream payloads are read; all49 input references are hash-verified. No archived coverage/P&L output is used to select the sample.

Integrity anchors:

- Manifest SHA256: `43755f5e8e2e95e1a958fa0767f953738dd8134b042e0c4630f21a09d6c6c701`.
- Report SHA256: `8bd1ca1418836c8b85c7d34cd5fd62927e710554750b92210d162ca100b6ad0d`.

Both referenced output hashes and all49 input hashes were independently verified after execution. Original data/sample manifests remain pinned and unchanged. Exclusive writes and hashes are integrity controls, not filesystem immutability or security signatures.

## Execution and tests

From `apps/web`:

```sh
pnpm exec tsx scripts/audit-v2-calibration-date-coverage.ts --output=../../tmp-v2-calibration-date-local-coverage
pnpm exec vitest run lib/trading-engine/__tests__/v2-calibration-date-coverage.test.ts lib/trading-engine/__tests__/v2-calibration-liquidity-sample.test.ts lib/trading-engine/__tests__/v2-calibration-liquidity-archive.test.ts lib/trading-engine/__tests__/v2-shared-account-replay.test.ts lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts
```

**253 tests passed across5 suites**, including60 new coverage tests. The diagnostic CLI exited0 after successfully reporting the incomplete window; that exit code does **not** authorize replay. Module and CLI editor diagnostics are clean. Independent scoped read-only review found no concrete blocker against the diagnostic contract.

No network/refetch, database operations, profile activation, trades, grid ranking, commit, deployment or production build. Known unrelated legacy suite failures remain outside this scoped validation.

## Recommended next increment

A separately declared **incomplete-window exploratory baseline replay** can use these21 complete dates, the same fixed20 symbols, and the unchanged75/80,20-bar,50bps,fixed2R policy under both5/10bps cost scenarios. Freeze its exclusion mask before viewing trade outcomes. Keep all10 excluded dates visible as coverage failures, never zero-trade successes.

That replay must not imply continuous August24–October6 account performance, opportunities/capacity on excluded days, independent validation, or a production-ready profile. Its state policy across missing dates must be explicit; do not sum independent-symbol accounts or invent unobserved liquidation/marks. Verify flat/no-pending state at each supplied session end before carrying account state across gaps. Net P&L already includes commissions once.

Do not run the24-profile sweep or freeze a winning candidate just because21 dates have complete data. First verify the baseline replay and adequacy of its closed-trade evidence. The original full-window guard remains blocked until authoritative data resolves gaps or an explicit incomplete-window research amendment is adopted.
