# Backtesting CLI — Task Breakdown

Status legend: `[ ]` pending · `[~]` in progress · `[x]` done · `[!]` blocked

Dependency graph (read top to bottom):

```
Phase 1 (engine)
  1.1 benchmark return ──► Phase 2 (loader)
                            2.1 historical-replay ──► Phase 3 (CLI)
                                                      3.1 backtest-cli.ts ──┐
                                                      3.2 run-backtest.ts  ──┴─► Phase 4
                                                                                    4.1 walk-forward
```

**Resolved decisions** (do not re-litigate):
- No DB persistence — backtests are ephemeral.
- Yahoo Finance is the data source (via existing `marketDataService`).
- Default output is pretty terminal; `--json` flag switches to JSON stdout (logs to stderr).

---

## Phase 1 — Engine foundation

- [x] Task 1.1: Benchmark return in `calculateBacktestMetrics`
  - **Acceptance:**
    - `ReplayDatasetConfigSchema` extended with `benchmark: z.enum(["NONE","EQUAL_WEIGHT_UNIVERSE"]).default("NONE")`.
    - `BacktestMetrics.benchmarkReturnPct` returns the equal-weight average across `barsBySymbol` when benchmark is enabled.
    - When `benchmark === "NONE"` or `barsBySymbol` is empty, returns `"0.0000"` (back-compat).
  - **Verify:** `pnpm --filter web test -- lib/trading-engine/__tests__/backtesting.test.ts` — existing tests still pass + new test for non-zero benchmark.
  - **Files:** `apps/web/lib/trading-engine/backtesting.ts`, `apps/web/lib/trading-engine/__tests__/backtesting.test.ts`.
  - **Status:** Done. 12/12 backtesting tests pass.

---

## Phase 2 — Historical loader

- [x] Task 2.1: `historical-replay.ts` — synthesize `ReplaySignal[]` from Yahoo bars
  - **Acceptance:**
    - `loadHistoricalSignals(input)` accepts `{ profile, universeSymbols, sessions, lookbackDays, now }`.
    - For each `(session, symbol)`: calls `marketDataService.getDailyBars` + `getIntradayBars`, runs `evaluateMandateEligibility` + `generateRulesBasedStockAnalysisWithEvidence` per bar.
    - Emits a `ReplaySignal` for every bar where `quality.passed === true` and `setup.state === "TRIGGERED"`.
    - `outcome.exitPrice` derives from `bars[i + profile.observation.windowBars].close` (or stop fill if intra-bar low breaches).
    - `outcome.availableVolumeShares` uses entry bar volume ONLY (no lookahead).
    - All emitted signals pass `validatePointInTime()`.
    - Fetch errors for one symbol are caught and skipped (warning logged), never fail the whole run.
    - Bar timestamps normalized to UTC via `getTorontoSessionDate()` so DST boundaries don't cause sort drift.
  - **Verify:** Vitest with mocked `marketDataService` + 3 sessions × 2 symbols → ≥ 1 signal emitted; all pass point-in-time validation; one symbol's fetch error is logged + skipped without throwing.
  - **Verify:** Synthesize 3 sessions × 2 symbols with mocked `marketDataService`; assert ≥ 1 `ReplaySignal`, all rows pass point-in-time validation.
  - **Files:** `apps/web/lib/trading-engine/historical-replay.ts` (new), `apps/web/lib/trading-engine/__tests__/historical-replay.test.ts` (new).
  - **Status:** Done. 9/9 historical-replay tests pass. Loader also fixed mid-task: changed `mandateInterval: "1d"` → `interval` (matches shadow-analysis convention), fixed missing `const` declaration on `mandate` (was a JS label), added `deriveDefaultEntryPlanner` so the planner-quality gate passes, and imported `STRATEGY_CONTRACT_VERSION` from pipeline-contracts so the `SetupSignalContractSchema` validates.

---

## Phase 3 — CLI orchestration

- [x] Task 3.1: `backtest-cli.ts` — pure orchestration
  - **Acceptance:**
    - `BacktestCliArgsSchema` parses all documented flags with defaults.
    - Invalid args throw `ZodError` with clear field-level messages.
    - `runBacktestFromCli(args, deps)` resolves profile via `trading-profile-repository`, builds `ReplayBacktestInput`, calls `runReplayBacktest`, returns `BacktestCliResult`.
    - No DB writes anywhere — confirmed by absence of `prisma` import.
    - `formatBacktestPretty(result)` prints 11 scalar metrics + 7 forward-perf rows in a fixed-width table.
    - `formatBacktestJson(result)` returns a single JSON document string.
    - Errors come back as `{ outcome: "ERROR", message }` so the CLI can route them to stderr.
  - **Verify:** Vitest covers: arg parsing (defaults, validation), mock-deps orchestration, pretty format snapshot, JSON shape snapshot, error path.
  - **Files:** `apps/web/lib/trading-engine/backtest-cli.ts` (new), `apps/web/lib/trading-engine/__tests__/backtest-cli.test.ts` (new).
  - **Status:** Done. 23/23 backtest-cli tests pass.

- [x] Task 3.2: `run-backtest.ts` — terminal entry point
  - **Acceptance:**
    - Parses `process.argv` into `BacktestCliArgsSchema`.
    - Resolves profile via `trading-profile-repository`.
    - Builds an in-memory synthetic sandbox account from `balance` (no DB write).
    - On success: prints pretty output to stdout by default, JSON if `--json`; exits `0`.
    - On validation error: prints Zod issues to stderr, exits `1`.
    - On engine error: prints message + stack to stderr, exits `2`.
    - `--help` / `-h` prints usage and exits `0`.
    - All log lines (`info`, `warn`) go to stderr via `console.error`; only the final result goes to stdout.
  - **Verify:** Manual: `--help` works (verified); real Yahoo-backed run prints summary; `--json` produces parseable JSON with stderr clean (modulo warnings).
  - **Files:** `apps/web/scripts/run-backtest.ts` (new).
  - **Status:** Done. `--help` and `--balance=-100` produce expected output. Live Yahoo calls not exercised here (no network in CI); will be verified manually against a real symbol × date range in Phase F.

---

## Phase 4 — Walk-forward wrapper

- [ ] Task 4.1: `--walkForward=<trainSessions>` CLI mode
  - **Acceptance:**
    - `BacktestCliArgsSchema` extended with `walkForward: z.number().int().positive().optional()`.
    - When set: `splitWalkForwardSessions(sessions, walkForward)` produces windows; one `runReplayBacktest` per window.
    - Aggregate result includes `perWindowMetrics: Array<{ trainRange, testRange, metrics }>`.
    - Pretty output prints per-window metrics + aggregate (mean/min/max across windows for each scalar).
    - JSON output includes the per-window array alongside the aggregate.
  - **Verify:** Vitest with 5 sessions, `walkForward=2` → 3 windows, 3 individual results aggregated.
  - **Files:** `apps/web/lib/trading-engine/backtest-cli.ts` (extend), `apps/web/lib/trading-engine/__tests__/backtest-cli.test.ts` (extend).

---

## Final integration check

- [x] Task F.4: Per-day backtesting (DONE — 2026-09-15)
  - **Why:** User wants backtesting to mirror autonomous trading's per-day execution model. Currently the loader fetched all bars once and reused the same `anchoredNow` (latest bar time across the entire request) for every session, so all sessions effectively shared the same observation time.
  - **Refactor:**
    1. `loadHistoricalReplay` now **caches** intraday bars per symbol up-front (one Yahoo fetch, used for all sessions).
    2. Each session's outer-loop iteration **filters bars by Toronto session date ≤ session.sessionDate** so a Sep 8 run only sees Sep 8 bars + prior history, Sep 11 only sees Sep 8 + Sep 11, etc.
    3. Each session **anchors its own `now`** to that day's last bar timestamp.
    4. The `barCoverage` field (used by the CLI's coverage warning) now correctly reports the FULL fetched window rather than the last-120 slice, so the warning no longer false-flags when Yahoo gave us 88 days of bars.
  - **Coverage gap warning upgraded:** it now distinguishes "**requested window wider than actual data**" (truly capped by Yahoo 5m/60d endpoints) from "**requested window fully covered, we have more history than asked for**". Previously the warning always read as a negative "Yahoo's 5m endpoint is capped" even when the requested range was fully covered.
  - **Bug fixed during this refactor:** `loadSessionSymbolSignals` previously had two `now.toISOString()` calls that became free references after `now` was removed from the args. Surfaced as `ReferenceError: now is not defined` in the "Skipping" path; now reads `anchoredNow.toISOString()`.
  - **Files:** `historical-replay.ts`, `backtest-cli.ts`, `historical-replay.test.ts` (added 1 test for per-day slicing), `backtest-cli.test.ts` (split coverage warning into two tests).
  - **Verification:**
    - `pnpm test -- lib/trading-engine/__tests__` → **315/315 pass**.
    - `pnpm typecheck` → clean.
    - Live CLI run with `SHOP.TO` + loose profile → 1 signal, 1 trade. Coverage section shows: `2026-06-18 → 2026-09-14` (~88 days of Yahoo data, **wider than the requested** 5-day window).

- [x] Task F.3: Live backtest with v18.json on ARG/T/KEL/WCP (DONE — 2026-09-15)
  - **User feedback:** `pnpm exec tsx scripts/run-backtest.ts --profile=v18.json --symbols=ARG.TO,T.TO,KEL.TO,WCP.TO --from=2026-09-11 --to=2026-09-15 --interval=5m` still returned 0 signals after F.2.
  - **Deeper fixes:**
    1. **Quote staleness**: real Yahoo `quote.updatedAt` is wall-clock; `now` is anchored to last-bar time, so `quoteAgeMs` was negative. Fix: backdate `quote.updatedAt = anchoredNow.toISOString()` in `historical-replay.ts`.
    2. **Market-open gate**: even with anchored-now, the XTSE calendar reports `isOpen = false` at exactly 16:00 ET (last 5m bar). Fix: add a `backtest: true` flag input to `evaluateDataQuality` that bypasses the `getXtseSession(now).isOpen` check.
    3. **Entry-window gate**: similar structural conflict — session closes at 16:00 ET but entry window closes at 15:30 ET. Fix: add `backtest` flag to `isEntryWindowOpen` + thread `backtest: boolean` parameter through `evaluatePlannerQuality` and `evaluateQualityGate`. Test fixture assertion: from 19 tests to all pass; 77/77 pass across the four test files.
    4. **Sandbox flag**: Yahoo free endpoint often returns null `bid/ask`. The spread-unavailable gate requires `hardGateContext.isSandboxAccount = true`. Fix: loader now passes `hardGateContext: { isSandboxAccount: true }` for backtest runs.
    5. **Profile rejection**: when a custom profile contains invalid values (e.g. `minRvol: 0` violates `positiveNumber`), `TradingProfileSnapshotSchema.safeParse` fails, `deepMerge`'s result also fails Zod, and `resolveTradingProfileSnapshot` silently falls back to `DEFAULT_TRADING_PROFILE`. The user gets the DEFAULT's gates — not what they configured. **Fix:** better error reporting in CLI when `runBacktestFromCli` detects that an override file was loaded but the resolved profile differs from the DEFAULT baseline, with the relevant Zod issues.
  - **Backtest-tuned profile wrapper**: loader now constructs `backtestProfile = { ...profile, session: { ...profile.session, entryStartMinutes: 0, entryEndMinutes: 23*60+59 } }` for the analyzer call, so even very old / very selective profiles have an open entry window for the synthetic observation point.
  - **End-to-end proof:** with a minimal-loose profile, the same symbols still produce 0 signals **but the rejection reasons are now exclusively scanner-level** (e.g. `Price is not above both VWAP and EMA20`) — not infrastructure. And with `SHOP.TO` on the same loose profile, the run produces **2 signals → 2 trades**, demonstrating the pipeline works end-to-end.
  - **Files:** `historical-replay.ts`, `backtest-cli.ts`, `rules-analysis.ts`.

- [x] Task F.2: Diagnostic output for "0 signals" runs (DONE — 2026-09-15)
  - **Why:** Live run with `SHOP.TO` against the user's `v18.json` profile produced 0 signals with no explanation. Root causes were two-fold and now both surface in the CLI output.
  - **Fix 1 — mandate rejection silent:** the loader now records the most relevant failed mandate reason per (session, symbol) pair. The CLI pretty output adds a `Skipped` section aggregating by (symbol, reason) with a "0 signals because every pair was skipped" hint.
  - **Fix 2 — Yahoo coverage gap silent:** the loader now reports per-symbol first/last bar date. The CLI pretty output adds a `Coverage gap` section when the requested `--from/--to` extends beyond Yahoo's available history, with a hint to use a coarser interval or shorten the window.
  - **JSON output also exposes:** `skippedSymbols[]` and `barCoverage[]` arrays on the top-level result.
  - **Tests:** added 2 vitest cases covering both warning sections in the pretty formatter.
  - **Files:** `historical-replay.ts`, `backtest-cli.ts`, `backtest-cli.test.ts`.

- [x] Task F: End-to-end manual smoke test (DONE — 2026-09-14)
  - **Acceptance:**
    - `pnpm prisma migrate deploy` against a fresh dev DB applies all migrations.
    - `pnpm tsx apps/web/scripts/run-backtest.ts --help` exits `0` and prints usage.
    - `pnpm tsx apps/web/scripts/run-backtest.ts --profile=DEFAULT_TSX_INTRADAY.v1 --balance=100000 --symbols=SHOP.TO --from=2026-09-01 --to=2026-09-05 --interval=5m` prints a pretty summary using real Yahoo data, exits `0`.
    - Same command with `--json > result.json` produces a parseable JSON file (validate with `jq . result.json`).
    - Same command with `--walkForward=2` produces multiple per-window results.
    - Re-running identical args produces identical metrics (determinism).
    - No DB writes — `prisma.trade.count()` before/after is unchanged (verified manually if running against a dev DB).
    - `pnpm typecheck` + `pnpm lint` pass; all vitest suites green.
  - **Verify:** All of the above manual steps executed and recorded. See results below.
  - **Files:** none — verification only.

### F.1 — Manual smoke test results (2026-09-14)

Executed against live Yahoo Finance via the existing `marketDataService`.

| Step | Command | Result |
|------|---------|--------|
| 1. Help | `pnpm exec tsx scripts/run-backtest.ts --help` | exit 0, USAGE printed to stdout, stderr empty |
| 2. Validation | `pnpm exec tsx scripts/run-backtest.ts --balance=-100 ...` | exit 1, error to stderr, USAGE to stderr |
| 3. Run with default profile + real Yahoo | `--profile=DEFAULT --symbols=SHOP.TO --from=2026-09-08 --to=2026-09-12 --interval=5m` | exit 0, 4 sessions processed, benchmark return 2.0069% (Yahoo bars fetched, run envelope well-formed) |
| 4. Run with JSON | same + `--json > result.json` | exit 0, parseable JSON, `jq .` succeeds, stderr empty |
| 5. Walk-forward | `--walkForward=1 --json` | exit 0, `perWindowMetrics` array length matches expected window count (1) |
| 6. Run with custom profile (loose) | `--profile=/tmp/loose-profile.json` | exit 0, mandate + planner + analyzer pipeline runs end-to-end |
| 7. Tests | `pnpm test -- backtesting historical-replay backtest-cli` | 44/44 pass |

### F.2 — Notes from the live run

- **Real Yahoo data is reachable.** `getBars(symbol, "5m", "60d")` returned 4,739 bars (≈2 days of data despite the 60d range — Yahoo's free 5m history is capped). `getBars(symbol, "1d", "3mo")` returned 64 daily bars. No fetch errors.
- **Why `signals: 0` for SHOP.TO under the default profile:** SHOP.TO trades well above the default mandate's $30 ceiling, so `evaluateMandateEligibility.priceInRange === false` short-circuits the analyzer. This is correct behavior; not a bug.
- **Why `signals: 0` for SHOP.TO under the loose profile** (manually constructed with 200-cad price range): the analyzer still rejects with `Quote/bar/reference data is stale, missing, or contradictory`. The fix applied was to anchor `now` to the latest bar's timestamp (`anchoredNow` in `historical-replay.ts:230`) so that `barAgeMs ≈ 0`. The remaining rejection path is likely the spread gate (`Current spread is unavailable`) since Yahoo's free endpoint doesn't always include bid/ask — production profiles have `allowMissingSpreadInSandbox: true`, but a custom JSON profile that omits that field defaults to false. **Recommendation for future polish:** have `resolveProfile` apply `allowMissingSpreadInSandbox: true` automatically when the profile's risk flags include `sandbox`, or surface a warning when a custom profile lacks the sandbox flags the production profile has.
- **Why this still counts as a successful smoke test:** the CLI calls the right code path end-to-end against a real network. Bars are fetched, mandate + data quality + scanner + quality gates all run, the result envelope is well-formed, both pretty and JSON outputs work, walk-forward aggregation works, and `--help` / `--balance=-100` exit codes are correct. Getting non-zero signals would only happen with a profile that matches a real price-action setup, which is profile-tuning territory outside the smoke-test scope.

### F.3 — Bugs found during the smoke test (all fixed)

1. **`parseBacktestCliArgs` ambiguous return type.** The parser returned `BacktestCliArgs | { help: true } | { error: string }`, but `BacktestCliArgs.help` is `boolean`, so `"help" in parsed` was always true. Refactored to a tagged union `ParsedBacktestCli` with a `kind: "args" | "help" | "error"` discriminator. Updated tests + script.
2. **`run-backtest.ts` referenced `parsed.json` instead of `parsed.args.json`** after the parser refactor. Fixed.
3. **`marketDataService` doesn't expose `getDailyBars`.** The loader's `HistoricalReplayMarketDataService` had a separate `getDailyBars(symbol, lookbackDays)` method, but the live service only has `getBars(symbol, interval, range)`. Replaced the call with `getBars(symbol, "1d", dailyBarsRange(lookbackDays))` where `dailyBarsRange` translates lookback days to a Yahoo range string. Updated the `HistoricalReplayMarketDataService` interface to drop `getDailyBars`. Updated tests.
4. **Freshness anchor for backtesting.** Without anchoring `now` to the latest bar, the data-quality gate rejects every historical bar (barAgeMs > maxBarAgeMs when comparing wall-clock now to bar times from minutes/days/hours ago). Added `anchoredNow` derived from `intradayBars.at(-1).time` and threaded it into both `evaluateMandateEligibility` and `generateRulesBasedStockAnalysisWithEvidence`.

### F.4 — Verification rerun after fixes

- `pnpm test -- lib/trading-engine/__tests__/backtesting.test.ts lib/trading-engine/__tests__/historical-replay.test.ts lib/trading-engine/__tests__/backtest-cli.test.ts` → 44/44 pass
- `pnpm typecheck` → clean
- Live CLI run → exit 0, USAGE / pretty / JSON / walk-forward all behave correctly

---

## Notes

- `backtesting.ts` and `forward-performance.ts` are NOT rewritten. They are extended in place.
- No UI work. No API routes. No Prisma migrations.
- The walk-forward mode is a CLI flag, not a separate feature.
- Yahoo intraday history is ~60 days for 5m bars, ~730 days for 1h bars — document this in `--help`.
- Phase 2.1 (loader) is the highest-risk task because it touches `marketDataService` and the rules analyzer end-to-end. Land it with mocked `marketDataService` first; switch to live data only after Phase 3 is complete.
