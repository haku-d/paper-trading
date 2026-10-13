# V2 autonomous chart replay — no-DB-write research simulator

## Purpose

Replay one completed XTSE session for one CAD `.TO` symbol using a strict `trading-profile.v2` JSON snapshot. This is a separate simulator, not a historical invocation of the account-backed dispatcher. It does not look up or activate profiles, write journals/orders, or use the market-data DB cache. Existing v1 replay and profile settings are unchanged.

Production's score feature builder is shared through `v2-chart-features.ts`; ATR/price is converted to percentage points to match the momentum scorer's thresholds. The replay uses `decideV2Entry`, regime classification, chart quality, risk evaluation and bar-state-machine exits. Execution/account state is simulated in memory.

## Run

From the workspace root, use the built-in v2 defaults:

```sh
pnpm --filter web exec tsx scripts/replay-v2-chart-signal-day.ts --profile=DEFAULT --symbol=SHOP.TO --date=2026-10-06 --balance=100000
```

Or supply your new JSON profile (path relative to `apps/web`, or an absolute path):

```sh
pnpm --filter web exec tsx scripts/replay-v2-chart-signal-day.ts --profile=trading-profile/v39-research-fixed-2r.json --symbol=BTO.TO --date=2026-10-07 --balance=100000 --target-r=2 --json
```

The file must contain a complete snapshot accepted by `TradingProfileSnapshotV2Schema`, either directly or wrapped in `{ "profile": ... }`. V1 snapshots, incomplete profiles and unknown profile fields are rejected; no automatic upgrade/default merging occurs. `DEFAULT` means `DEFAULT_TRADING_PROFILE_V2`, not the v1 default. No `STRATEGY_V2_ENABLED` flag or persisted account profile is needed because this command explicitly runs v2 research logic.

Supported initially: one symbol, one session, 5-minute profiles, three-bar observation base window, at most two extensions. Exit codes: 0 success, 1 CLI argument errors, 2 profile/data/runtime errors.

The strategy specification (§18) establishes Fixed 2R as baseline. `--target-r=2` is the default; `--target-r=2.25` is an explicitly tagged research alternative, not an active strategy change. A profile requiring more R than its selected target is rejected before fetching data (`REPLAY_EXIT_POLICY_INCONSISTENT`). Historical v37/v38 remain untouched. Both v39 files are unactivated research drafts; the only policy setting changed from v38 is the named variant's minimum R:R.

To compare both research drafts on identical inputs and archive the data before execution:

```sh
pnpm --filter web exec tsx scripts/compare-v2-replay-correctness.ts --symbols=BTO.TO,BB.TO,ATH.TO,MU.TO,WCP.TO,BTE.TO --date=2026-10-07 --balance=100000 --output=../../tmp-v39-comparison-new
```

The comparison output directory must not exist. It retains all four bounded bar responses per symbol, metadata, request timestamps/periods, dataset/profile/source hashes, run statuses and full results. It requires complete symbol and benchmark sessions. This is a fresh archived dataset, **not** exact original-incident reproduction. It also records the BTO.TO 13:10 Toronto diagnostic candidate.

## Data and safety

The CLI calls the Yahoo historical HTTP client directly, with date-bounded periods for symbol and first configured regime benchmark, plus prior daily history. It validates provider currency, venue, symbol and interval metadata before accepting data. There are no live quote requests or DB-cache calls. Yahoo receives symbol/date requests and may restrict intraday retention or rate-limit requests; no paid API key is introduced.

Only completed candle prefixes enter signal detection, score and regime calculation. Orders fill at the next contiguous candle open. Same-day/future daily history is excluded. Missing/gapped candles or insufficient history fail rather than falling back to live data. Partial contiguous sessions are reported as such through bar counts/open trades/pending orders; no synthetic end-of-input liquidation is made.

The programmatic `buildV2ChartSignalDayReplay` API accepts historical bar fixtures without network requests, optional spread/corporate-action fixtures, and slippage. Those fixture inputs must be CAD/Toronto data and events known at the time, not hindsight-only observations.

## Output

Pretty output includes entry/rejection/exit decisions, exit-policy identity, scores, regime/gap, reason counts, trades, net P&L, cash/equity and assumptions. `--json` additionally returns every candle's timeline row and entry evidence: ATR amount/percentage points/reference, scorer components, gate status, raw/rounded stop distance, achieved/required R:R and actual quality measurements. Unavailable brackets remain unavailable; no minimum-bps bracket is fabricated without ATR. Next-open evidence is retained even if risk or bracket validity rejects the entry. A successful command can legitimately produce zero trades; inspect rejection reasons rather than treating zero trades as a runtime failure.

## Important limitations

- ATR scoring now uses percentage points consistently: an ATR/price ratio of `0.008` is supplied as `0.8` (0.8%), anchored to the matching completed trigger close (quote fallback only when no matching trigger bar exists). Missing/invalid ATR or reference remains null and ineligible. The 0.35% floor and trigger-inclusive RVOL denominator are unchanged. A passing score does not imply entry; regime, quality, risk, session and fill checks remain effective.
- Simulation is not production execution parity: stops use one ATR/minimum stop bps and targets use the explicitly selected fixed R policy. Decimal stop rounding is downward at eight research decimals; targets derive from actual rounded risk and round upward. This is research numeric precision, **not exchange/broker tick rounding**. Upper ATR limits and next-open quality/risk checks still reject infeasible or drifted brackets. There is no structural plan persistence, partial runner, chart-out exit or profit-protection overlay.
- Next-open fills apply adverse slippage (default 5 bps) and profile commissions. Stop gaps fill at the worse open; stops win ambiguous stop/target candles. Exact intrabar execution times are unknown and tagged in trade output.
- Historical spreads and corporate actions are not fetched by the CLI. Quality policy handles missing spreads; production score currently assumes 8 bps. No supplied corporate-action events means none are known, not proof that none occurred.
- Production score retains placeholder structure/participation features. Production gap gates do not honor every profile knob. Regime uses only the first benchmark with session intraday EMAs; no proxy fallback is simulated.
- This does not verify `shouldUseV2Strategy`, repository schema preservation, profile settings, or production order persistence. A passing replay is not evidence that the account-backed dispatcher selects v2.

## Tests

```sh
pnpm --filter web test lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts
```

Tests trap DB/cache access and cover strict profiles, future-data invariance, regime/gap/entry rejections, next-open sizing, commissions and cash reconciliation, stop/target ambiguity, gap timestamps, bar-state exits, missing history, bounded requests and provider metadata validation.
