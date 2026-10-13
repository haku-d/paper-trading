# V2 calibration — prior-liquidity sample results

## Outcome

The daily-only rule selected **20 symbols from47 mandate-eligible names**, considering all96 original discovery names. Selection was saved before coverage was read. **Seven selected names fail the existing conservative coverage policy**, so the24-profile sweep remains blocked. No symbol was replaced, no network refetch occurred, and no replay/P&L ranking was performed.

This is a data-coverage result, **not a no-trade result or a calibrated profile**. Price, liquidity, quality, ATR, regime, risk, target and exit policies are unchanged.

## Declared rule

- Selection as-of: **August24 XTSE open,13:30UTC**.
- Inputs: prior completed daily OHLCV only, for all96 original names.
- Required trailing window:20 actual XTSE sessions, **July24–August21**, excluding weekends and Civic Holiday.
- Eligibility: latest completed close CAD1–50 inclusive; ADV ≥300000 shares; median daily dollar volume ≥CAD2000000; valid contiguous prior daily history and matching CAD/Toronto1d metadata.
- Rank: median daily dollar volume descending, ADV descending, normalized symbol ascending.
- Size: exactly20. Fewer than20 eligible names means no smaller sample.
- No coverage, signal, score, P&L or intraday input participates in selection. Future/current daily rows are filtered before OHLCV/order checks, so their values cannot change selection.
- A selected symbol cannot be replaced after its coverage is inspected; sample size cannot be tuned to make coverage pass.

The methodology was declared after the original acquisition's coverage problems were known. It is not a preregistered independent validation. Membership still comes from a current-discovery selected/survivorship-biased96-name list, and historical candles were retrieved after the period—not verified point-in-time membership or original-vintage prices.

## Frozen sample, in liquidity-rank order

1. CVE.TO
2. BCE.TO
3. K.TO
4. T.TO
5. FM.TO
6. RCI-B.TO
7. HBM.TO
8. LUN.TO
9. WCP.TO
10. EQX.TO
11. AC.TO
12. IVN.TO
13. CS.TO
14. AG.TO
15. OTEX.TO
16. IMG.TO
17. OGC.TO
18. TA.TO
19. BB.TO
20. BTO.TO

All96 eligibility decisions and the full47-name eligible ranking are retained, not just selected winners.

## Coverage and gap evidence

The sample reuses the original archived coverage policy: an invalid raw candle anywhere in a requested stream invalidates that stream for every date. The policy was **not relaxed** in this increment. The31-date ×20-name sample consequently has zero full-sample eligible dates and `sweepAllowed:false`;13 selected names pass the entire window.

Reading the selected archived intraday streams **after selection** identifies61 nullOHLCV rows across10 distinct regular-session dates:

| Selected symbol | Null candle rows | Affected dates |
|---|---:|---|
| FM.TO |51 |September30 |
| RCI-B.TO |1 |August31 |
| LUN.TO |1 |August24 |
| OTEX.TO |3 |August28; September17,21 |
| OGC.TO |3 |August26,31; October1 |
| TA.TO |1 |August25 |
| BTO.TO |1 |August27 |

The zero eligible-date count is the result of **conservative full-stream rejection**, not proof that every one of the31 dates has a local gap. Twenty-one dates are not among the listed null-row dates; this is only a null-row diagnostic, **not a newly certified21-session dataset or permission to skip10 dates and run a sweep**. Do not impute candles, assume a halt, or fabricate zero-volume/no-trade bars from these nulls.

XIU benchmark coverage remains complete for31 dates. The missing candle data, not benchmark warmup or engine score, is the current blocker.

## Implementation

- `apps/web/lib/trading-engine/v2-calibration-liquidity-sample.ts`: pure selector using actual liquidity/calendar validators, deterministic tie-breaks, prior-only filtering, baseline-mandate checks and full evidence.
- `apps/web/lib/trading-engine/v2-calibration-liquidity-archive.ts`: offline orchestration with trusted original hash pins, exclusive/protected output paths, declaration-before-daily and selection-before-coverage ordering, exact coverage matrices and fail-closed source/write checks.
- `apps/web/scripts/select-v2-calibration-liquidity-sample.ts`: thin offline CLI; no provider/replay/database imports.
- Adjacent selector/workflow test files:46 selector and35 synthetic workflow tests.

Original protocols/data are untouched. The amended sample protocol distinguishes original96-name acquisition provenance from the active20-name sample. Coverage is hash-verified and parsed from the same read; duplicates/missing pairs or non-boolean completeness cannot authorize a sweep. Protected archive ancestors and symlink output paths are rejected before writes. Interrupted write paths fail closed.

## Artifacts and validation

New archive: `tmp-v2-calibration-prior-liquidity-sample/`:

- `declaration.json`: policy/source identities written before any daily stream was opened.
- `selection.json`: all96 decisions,47-name ranking,20-name selection and daily input hashes.
- `sample-protocol.json`: amended exploratory protocol saved before coverage inspection; same bounded grid/costs/frozen policies.
- `coverage.json`: original conservative coverage filtered to the fixed sample; no replacement or trading outcome.
- `manifest.json`: COMPLETE archive, blocked sweep; all four referenced artifact hashes verified.

Manifest SHA256: `0cd2b2d5cbf3fa35fefdb0aea1c3999d79a8fce4ad973badf912ccb968045a97`.

Executed from `apps/web`:

```sh
pnpm exec tsx scripts/select-v2-calibration-liquidity-sample.ts --output=../../tmp-v2-calibration-prior-liquidity-sample
pnpm exec vitest run lib/trading-engine/__tests__/v2-calibration-liquidity-sample.test.ts lib/trading-engine/__tests__/v2-calibration-liquidity-archive.test.ts lib/trading-engine/__tests__/chart-daily-liquidity.test.ts lib/trading-engine/__tests__/v2-shared-account-replay.test.ts lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts lib/trading-engine/__tests__/v2-replay-bracket.test.ts
```

CLI exited **2**, intentionally indicating insufficient coverage after completing selection/coverage artifacts. **226 tests passed across6 suites**. Independent scoped re-review found no remaining concrete blocker after output-protection, same-buffer coverage verification and workflow-test fixes; it independently passed81 selector/workflow tests. Both new libraries have clean editor diagnostics. No network, DB query/mutation, active-profile change, production build, commit or deployment.

## Next boundary

**Keep this20-name sample fixed.** Another universe cut based on observed coverage would defeat the selection rule.

To evaluate the complete31-session window, resolve the61 missing rows using a verified independent5m source/export, preserving original evidence and explicit provenance. No paid service/key is authorized yet. Alternatively, any incomplete-window research requires an explicit amended coverage contract; it cannot masquerade as complete chronological account performance or independent validation. Do not weaken entry gates to address missing market data.

The24-profile sweep, candidate freeze and prospective holdout remain pending.
