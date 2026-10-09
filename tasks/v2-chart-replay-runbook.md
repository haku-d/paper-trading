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
pnpm --filter web exec tsx scripts/replay-v2-chart-signal-day.ts --profile=trading-profile/v2.json --symbol=SHOP.TO --date=2026-10-06 --balance=100000 --json
```

The file must contain a complete snapshot accepted by `TradingProfileSnapshotV2Schema`, either directly or wrapped in `{ "profile": ... }`. V1 snapshots, incomplete profiles and unknown profile fields are rejected; no automatic upgrade/default merging occurs. `DEFAULT` means `DEFAULT_TRADING_PROFILE_V2`, not the v1 default. No `STRATEGY_V2_ENABLED` flag or persisted account profile is needed because this command explicitly runs v2 research logic.

Supported initially: one symbol, one session, 5-minute profiles, three-bar observation base window, at most two extensions. Exit codes: 0 success, 1 CLI argument errors, 2 profile/data/runtime errors.

## Data and safety

The CLI calls the Yahoo historical HTTP client directly, with date-bounded periods for symbol and first configured regime benchmark, plus prior daily history. It validates provider currency, venue, symbol and interval metadata before accepting data. There are no live quote requests or DB-cache calls. Yahoo receives symbol/date requests and may restrict intraday retention or rate-limit requests; no paid API key is introduced.

Only completed candle prefixes enter signal detection, score and regime calculation. Orders fill at the next contiguous candle open. Same-day/future daily history is excluded. Missing/gapped candles or insufficient history fail rather than falling back to live data. Partial contiguous sessions are reported as such through bar counts/open trades/pending orders; no synthetic end-of-input liquidation is made.

The programmatic `buildV2ChartSignalDayReplay` API accepts historical bar fixtures without network requests, optional spread/corporate-action fixtures, and slippage. Those fixture inputs must be CAD/Toronto data and events known at the time, not hindsight-only observations.

## Output

Pretty output includes entry/rejection/exit decisions, scores, regime/gap, reason counts, trades, net P&L, cash/equity and assumptions. `--json` additionally returns every candle's timeline row. A successful command can legitimately produce zero trades; inspect rejection reasons rather than treating zero trades as a runtime failure.

## Important limitations

- ATR scoring uses percentage points consistently: an ATR/price ratio of `0.008` is supplied to the scorer as `0.8` (0.8%). This corrects the former fractional-input mismatch. A passing score still does not imply an entry; setup, regime, quality, risk, session and fill checks remain in force.
- Simulation is not production execution parity: stops use one ATR/minimum stop bps and targets use fixed 2R with a small rounding buffer. A profile requiring more than 2R will reject the simulated target; keep the configured minimum reward/risk consistent with the selected exit model. There are no structural plan persistence, partial runners, chart-out exits or profit-protection overlays.
- Next-open fills apply adverse slippage (default 5 bps) and profile commissions. Stop gaps fill at the worse open; stops win ambiguous stop/target candles. Exact intrabar execution times are unknown and tagged in trade output.
- Historical spreads and corporate actions are not fetched by the CLI. Quality policy handles missing spreads; production score currently assumes 8 bps. No supplied corporate-action events means none are known, not proof that none occurred.
- Production score retains placeholder structure/participation features. Production gap gates do not honor every profile knob. Regime uses only the first benchmark with session intraday EMAs; no proxy fallback is simulated.
- This does not verify `shouldUseV2Strategy`, repository schema preservation, profile settings, or production order persistence. A passing replay is not evidence that the account-backed dispatcher selects v2.

## Tests

```sh
pnpm --filter web test lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts
```

Tests trap DB/cache access and cover strict profiles, future-data invariance, regime/gap/entry rejections, next-open sizing, commissions and cash reconciliation, stop/target ambiguity, gap timestamps, bar-state exits, missing history, bounded requests and provider metadata validation.
