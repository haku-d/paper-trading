# V2 calibration — Slice 2 shared-account results

## Outcome

Chronological shared-account research coordination is implemented and verified. Four runs on previously inspected frozen diagnostic sessions completed with **zero trades**. This is decision/ledger validation, **not a performance estimate or a calibrated-profile recommendation**. No active profile, application database, historical archive, deployment or account was changed.

## Implementation and contracts

- `apps/web/lib/trading-engine/v2-shared-account-replay.ts`: one carried cash/equity/high-water-mark account across symbols and sessions, pending reservations, deterministic score-descending then lexical tie-breaks, and admission rechecks using canonical v2 decision logic.
- `apps/web/lib/trading-engine/v2-chart-signal-day-replay.ts`: extracted shared trigger evaluation without replacing real signal detection, scoring, regime, quality or risk evaluation.
- `apps/web/lib/trading-engine/__tests__/v2-shared-account-replay.test.ts`: 61 tests covering cross-symbol contention, reservation accounting, session transitions, loss locks, ordering invariance, fees/slippage and independent admission arithmetic.

OPEN phase processes existing opening-gap exits, current OPEN marks, loss locks and pending fills. CLOSE phase processes conservative intrabar exits, closing marks/locks and new candidates. A later intrabar exit cannot fund an earlier opening fill. Targets touched at OPEN fill at the exact limit; intrabar target timestamps remain unknown. Stop-first ambiguity handling is unchanged.

Fixed entry quantities are rejected rather than resized at fill. Admission percentage caps use projected **post-entry-fee/slippage marked equity**, excluding only the candidate's own pending reservation. Planned stop risk is distinct from all-in realized loss. Unknown sectors share a conservative exposure bucket; there is no pyramiding.

Session-baseline marked losses include unrealized P&L and fees. Daily/streak entry locks reset only at the next supplied session; global peak/drawdown state persists. Entry locks cancel pending entries but do not disable exits.

**Limits are admission checks, not guarantees against future drift:** market moves can change percentage exposure/risk after admission. Actual pre-fill drawdown is checked before entry; admitted execution costs can subsequently latch a halt. Gaps, costs and intrabar moves can overshoot a loss threshold. This simulator does not establish exact intrabar paths, partial fills, production execution parity or deployed account safety.

## Frozen diagnostic archive

`tmp-v2-calibration-shared-account/manifest.json` records dataset, profile, result and source hashes. Its local `run-frozen-diagnostics.ts` harness uses archived inputs only, verifies response/timestamp hashes and CAD/Toronto metadata, and asserts benchmark copies are identical within each date. The coordinator requires complete aligned XTSE sessions. Archived extra outside-session candles are retained but not simulated.

Inputs:

- October 7: ATH, BB, BTE, BTO, MU and WCP from `tmp-v2-post-migration-replay-2026-10-07/`.
- October 9: IVN from `tmp-v2-ivn-replay-2026-10-09/`.
- Shared XIU benchmark per date; real detector, no marker seam, no network/refetch.

Each run starts **CAD100000 once for the whole two-session replay**, not once per symbol. The dates are nonconsecutive and symbol coverage differs; this is not a continuous whole-market account backtest. Nonzero financial carryover is tested with fixtures, not demonstrated by these zero-fill historical observations.

Derived, unactivated research input identities preserve the archived v39 fixed-2R baseline while declaring fees explicitly. Only regime warmup differs between 20 and 6 bars. Six bars means 30 minutes. SUPPORTIVE75/NEUTRAL80, minimum stop50bps, trigger-anchored2R, HOSTILE exclusion and other frozen constraints remain unchanged.

| Regime warmup | Slippage | Commission/fill | Rejected entries | Trades | Ending equity | Max marked drawdown |
|---|---|---|---:|---:|---:|---:|
| 20 bars | 5bps | max(CAD1, CAD0.005 × shares) | 89 | 0 | CAD100000 | 0% |
| 20 bars | 10bps | Same | 89 | 0 | CAD100000 | 0% |
| 6 bars | 5bps | Same | 89 | 0 | CAD100000 | 0% |
| 6 bars | 10bps | Same | 89 | 0 | CAD100000 | 0% |

Each run has 156 account candles and 312 OPEN/CLOSE rows, spanning 546 symbol candles. No open positions or pending entries remain; no commission is incurred without fills. Expectancy and profit factor are **undefined**, not zero or infinity.

Six-bar IVN diagnostics retain the earlier findings: 10:45 Toronto score63 fails the base regime threshold; 10:50 score76 fails the independent elevated-gap premium; 11:05 score88 becomes pending. At the next contiguous OPEN boundary, baseline costs fail minimum stop distance; stress costs fail per-trade risk and minimum R:R. CLOSE trigger and following OPEN may share a timestamp: this is an observation/fill boundary, not use of future candle values. The shared replay's fill timestamp must not be confused with the following candle's completion time.

Reason counters include multiple reasons per event and pending as well as rejected events; they are not mutually exclusive blocker counts. They are recorded in the manifest, not presented as sums of independent portfolio returns.

## Validation

Executed from `apps/web`:

```sh
pnpm exec tsx ../../tmp-v2-calibration-shared-account/run-frozen-diagnostics.ts
pnpm exec vitest run lib/trading-engine/__tests__/v2-shared-account-replay.test.ts lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts lib/trading-engine/__tests__/v2-entry-gap-gates.test.ts lib/trading-engine/__tests__/v2-runner-diagnostics.test.ts lib/trading-engine/__tests__/v2-runner-integration.test.ts lib/trading-engine/__tests__/v2-sandbox-lifecycle.test.ts lib/trading-engine/__tests__/v2-bto-frozen-prefix.test.ts lib/trading-engine/__tests__/v2-replay-bracket.test.ts
```

**210 tests passed across 8 suites**, including 61 shared-account tests. Independent scoped review in the preceding work session found no concrete remaining coordinator blocker after the post-cost-equity admission fix and independently passed 127 replay/bracket tests. This is not a full-suite or production-parity certification. Known legacy fixture failures remain documented in Slice 1. No production build was run because its workflow applies migrations/seeds.

The harness uses exclusive artifact creation and deliberately refuses to overwrite a completed experiment. Coordinator/day-replay source copies are retained under the archive's `source/`; the manifest additionally hashes the broader source/config inventory.

## Next boundary

Slice 3 preflight discovered prior exposure inside the proposed holdout and incomplete historical-universe provenance. See `tasks/Trading_Engine_V2_Calibration_Dataset_Audit.md`. Do not run the proposed split as independent validation or rank a winner until that contract is corrected.
