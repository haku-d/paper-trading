# Implementation Plan: CLI Profile-Aware Backtesting

## Overview

Wire up the existing `runReplayBacktest` engine (`apps/web/lib/trading-engine/backtesting.ts`) so a developer can run a real backtest from the terminal against historical bars, with explicit:

- Trading profile version ID
- Initial account balance
- Symbol list
- Date range
- Bar interval

Backtests are **ephemeral by design** — no DB persistence, no user scoping, no `BacktestRun` rows. Output is JSON for machine consumption, with a pretty-printed terminal view by default.

## Resolved Decisions

1. **No backtest user, no persistence.** Backtests never write to the DB. Skip `persistBacktestRun`, the `BacktestDatasetVersion` model, and the `BacktestRun.trades` column.
2. **Yahoo Finance as the data source.** Fetch daily + intraday bars directly from the existing Yahoo adapter (`apps/web/lib/market-data/yahoo-finance.ts`). Reuse the same call sites as `shadow-analysis.ts`.
3. **JSON output, pretty by default.** The CLI prints a human-friendly summary by default. `--json` switches stdout to a single JSON document for piping into other tools.

## What's Already Built (verified, do NOT redo)

- `apps/web/lib/trading-engine/backtesting.ts:295` — `runReplayBacktest(input)` consumes `ReplayBacktestInput { userId, profile, strategyVersionId, sessions[], barsBySymbol? }`.
- `apps/web/lib/trading-engine/backtesting.ts:197` — `replaySignal()` reuses production `evaluateRiskDecision()` + `buildDeterministicTradePlan()`.
- `apps/web/lib/trading-engine/backtesting.ts:248` — `calculateBacktestMetrics()` emits `expectancy, profitFactor, totalPnl, maxDrawdown, ...`.
- `apps/web/lib/trading-engine/backtesting.ts:324` — `splitWalkForwardSessions()` for walk-forward windows.
- `apps/web/lib/trading-engine/forward-performance.ts:116` — `sweepForwardPerformance()` for +1…+12 bar return / MAE / MFE.
- `apps/web/lib/trading-engine/rules-analysis.ts:875` — `generateRulesBasedStockAnalysisWithEvidence()` emits the scanner/setup/score/quality evidence needed for `ReplaySignal`.
- `apps/web/lib/trading-engine/shadow-analysis.ts` — wraps the analyzer + market-data loader; the template for our historical loader.
- `apps/web/lib/market-data/yahoo-finance.ts` — Yahoo adapter (daily + intraday endpoints).
- `apps/web/lib/market-data/market-data-service.ts` — `marketDataService.getDailyBars` / `getIntradayBars` thin wrappers.
- 7 vitest suites already cover: replay determinism, lookahead rejection, fill modeling, metrics, walk-forward split, forward performance, persistence.

## Verified Gaps

- No caller of `runReplayBacktest` outside the test file.
- `barsBySymbol` is optional → without a historical-bar loader, the forward-performance table returns zero-count rows.
- `ReplaySignal.outcome` is pre-orchestrated; we need a synthesizer that derives it from historical bars using the same fill model the engine already applies.
- `benchmarkReturnPct` is hard-coded `"0.0000"` at `backtesting.ts:291`.
- `BacktestRun.trades` isn't persisted today. With "no persistence" decision, this is no longer a concern.
- No CLI script under `apps/web/scripts/`.

## Goals

- Run a backtest from terminal: `pnpm tsx apps/web/scripts/run-backtest.ts --profile=<id> --balance=<cad> --symbols=A.TO,B.TO --from=YYYY-MM-DD --to=YYYY-MM-DD --interval=5m`.
- Data fetched live from Yahoo Finance via the existing adapter.
- Output: pretty-printed terminal summary by default, `--json` for machine consumption.
- Walk-forward windows supported via `--walkForward=<trainSessions>`.
- Deterministic contract preserved: same `(profileVersionId, randomSeed, dataset)` → byte-identical metrics.
- No DB writes. No `BacktestRun` rows. No `BacktestDatasetVersion` model.

## Non-Goals

- No dashboard UI, no API routes.
- No DB persistence of any kind.
- No TSX60 benchmark — equal-weight universe return only.
- No integration with `durable-jobs.ts` / `EngineJob` queue. Runs are synchronous in the CLI process.
- No dataset marketplace / sharing.
- No CLI for profile sweeps across multiple `TradingProfileVersion`s (run the CLI twice if you want to compare).

## Tech Stack

No new dependencies. TypeScript, Next.js scripts, Zod, Decimal.js, vitest.

## Commands

```bash
# Type-check + lint
pnpm --filter @paper-trading/web typecheck
pnpm --filter @paper-trading/web lint

# Unit tests
pnpm --filter @paper-trading/web test -- apps/web/lib/trading-engine/__tests__/backtesting.test.ts
pnpm --filter @paper-trading/web test -- apps/web/lib/trading-engine/__tests__/historical-replay.test.ts
pnpm --filter @paper-trading/web test -- apps/web/lib/trading-engine/__tests__/backtest-cli.test.ts

# Backtest (pretty terminal output)
pnpm --filter @paper-trading/web exec tsx apps/web/scripts/run-backtest.ts \
  --profile=DEFAULT_TSX_INTRADAY.v1 \
  --balance=100000 \
  --symbols=SHOP.TO,RY.TO,ENB.TO \
  --from=2026-08-01 --to=2026-09-08 \
  --interval=5m

# Backtest (machine-readable JSON to stdout)
pnpm --filter @paper-trading/web exec tsx apps/web/scripts/run-backtest.ts \
  --profile=DEFAULT_TSX_INTRADAY.v1 \
  --balance=100000 \
  --symbols=SHOP.TO,RY.TO,ENB.TO \
  --from=2026-08-01 --to=2026-09-08 \
  --interval=5m \
  --json > result.json

# Walk-forward windows
pnpm --filter @paper-trading/web exec tsx apps/web/scripts/run-backtest.ts \
  --profile=DEFAULT_TSX_INTRADAY.v1 \
  --balance=100000 \
  --symbols=SHOP.TO,RY.TO \
  --from=2026-08-01 --to=2026-09-08 \
  --interval=5m \
  --walkForward=3
```

## Project Structure (new files)

```
apps/web/scripts/
  run-backtest.ts                    # NEW: CLI entry point

apps/web/lib/trading-engine/
  historical-replay.ts               # NEW: synthesize ReplaySignal[] from historical bars
  backtest-cli.ts                    # NEW: pure orchestration (parse args, build input, call engine, format output)

apps/web/lib/trading-engine/__tests__/
  historical-replay.test.ts          # NEW
  backtest-cli.test.ts               # NEW
```

No new top-level directories. No UI, no API routes, no Prisma changes.

## Code Style

Follow existing `backtesting.ts` conventions:

- Decimal math via `new Decimal(...)`, `.toDecimalPlaces(4)` for prices, `.toDecimalPlaces(8)` for quantities.
- Zod `.strict()` everywhere.
- Reuse `evaluateRiskDecision`, `buildDeterministicTradePlan`, `generateRulesBasedStockAnalysisWithEvidence` verbatim — no shadow logic.
- CLI argument parsing via a single Zod schema (`BacktestCliArgsSchema`); no third-party CLI parser.
- Tests use `vi.mock("@/lib/db")`; mock `marketDataService` via the same pattern.

## Testing Strategy

Per `.agents/skills/unit-testing/SKILL.md` — service tests in `lib/trading-engine/__tests__/`. Three categories, all vitest:

1. **Pure logic tests** for `backtest-cli.ts` (arg parsing, summary formatting). No DB, no network.
2. **Service-class tests** for `historical-replay.ts` with mocked `marketDataService`.
3. **Existing backtesting tests** get one new assertion: benchmark return is non-zero when configured.

Manual verification (documented in todo):
- Run CLI on a real Yahoo-Finance-backed symbol × date range; confirm metric summary prints.
- Same run with `--json` produces a single parseable JSON document on stdout.
- Walk-forward mode produces N+1 results (one per window).

## Boundaries

**Always:**
- Reuse `runReplayBacktest` / `evaluateRiskDecision` / `buildDeterministicTradePlan` — no duplicated logic.
- Sort `ReplaySignal[]` by `(asOf, signalId)` before replay.
- Honor `TradingProfileSnapshot` for every threshold — never hard-code a profile value in CLI/backtest code.
- All signals must pass `validatePointInTime()` (no lookahead).
- No DB writes — never call `persistBacktestRun`, never write to `backtest_runs`, `engine_metrics`, or any other table.

**Ask first:**
- Replacing `tsx` runner with a `package.json` script.
- Switching the data source away from Yahoo Finance.
- Adding any kind of caching layer for fetched bars.

**Never:**
- Place trades from a backtest.
- Bypass `evaluateRiskDecision` / `buildDeterministicTradePlan` with simplified logic.
- Modify `risk-evaluation.ts`, `trade-planning.ts`, `rules-analysis.ts` to add backtest-only branches.
- Persist anything to the database.
- Hard-code profile thresholds inside the backtest layer.

## Implementation Phases

### Phase 1 — Engine foundation

#### Task 1.1: Benchmark return in `calculateBacktestMetrics`

- Extend `ReplayDatasetConfigSchema` (in `backtesting.ts`) with `benchmark: z.enum(["NONE", "EQUAL_WEIGHT_UNIVERSE"]).default("NONE")`.
- Compute equal-weight average of `barsBySymbol[s][0].close → barsBySymbol[s][last].close` per symbol, average across symbols.
- Replace hard-coded `"0.0000"` at `backtesting.ts:291`.
- Existing tests: add a benchmark fixture, assert `benchmarkReturnPct` is non-zero for `EQUAL_WEIGHT_UNIVERSE`.
- **Files:** `apps/web/lib/trading-engine/backtesting.ts`, `apps/web/lib/trading-engine/__tests__/backtesting.test.ts`.
- **Verify:** Existing deterministic + metric tests still pass; new test asserts benchmark value.

### Phase 2 — Historical loader

#### Task 2.1: `historical-replay.ts` — synthesize `ReplaySignal[]` from Yahoo bars

- `loadHistoricalSignals(input: { profile, universeSymbols, sessions: { sessionDate, symbols }[], lookbackDays: number, now: Date })`.
- For each `(session, symbol)`:
  - Fetch daily bars via `marketDataService.getDailyBars(symbol, lookbackDays)` (same call as `shadow-analysis.ts:79`).
  - Fetch intraday bars via `marketDataService.getIntradayBars(symbol, sessionDate, DECISION_BAR_INTERVAL_MS)` (same as `shadow-analysis.ts:81`).
  - Compute `mandate.eligible` from `evaluateMandateEligibility()`.
  - Run `generateRulesBasedStockAnalysisWithEvidence()` once per bar.
  - Emit a `ReplaySignal` for every bar where `quality.passed === true` and `setup.state === "TRIGGERED"`.
  - `signal.outcome = synthesizeOutcomeFromBars(signal, bars)`:
    - `entryPrice = plan.entry.limitPrice`
    - `exitPrice = bars[i + observationBars].close` (or stop fill if intra-bar low breaches stop first)
    - `exitReason = "time" | "stop" | "target"`
    - `availableVolumeShares = entryBar.volume` (NOT exit bar — avoid lookahead).
- `observationBars` reads from `profile.observation.windowBars` — single source of truth with live engine.
- **Files:** `apps/web/lib/trading-engine/historical-replay.ts` (new), `__tests__/historical-replay.test.ts` (new).
- **Verify:** Synthesize 3 sessions × 2 symbols with mocked `marketDataService`; assert ≥ 1 `ReplaySignal`, all rows pass `validatePointInTime()`.

### Phase 3 — CLI orchestration

#### Task 3.1: `backtest-cli.ts` — pure orchestration

- `BacktestCliArgsSchema` (Zod):
  - `profile: z.string().min(1)` — accepts either `profileId` or `profileVersionId`. Resolve via `trading-profile-repository`.
  - `balance: z.number().positive()` — initial account balance in CAD. Required.
  - `symbols: z.array(z.string().min(1)).min(1)` — required.
  - `from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)` — required.
  - `to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)` — required.
  - `interval: z.enum(["1m","5m","15m","30m","1h"]).default("5m")`.
  - `walkForward: z.number().int().positive().optional()` — when set, runs anchored walk-forward instead of a single run.
  - `fillModel: BacktestFillModelSchema.partial().optional()`.
  - `randomSeed: z.string().min(1).default(() => randomUUID())`.
  - `strategyVersionId: z.string().min(1).default("rules-mvp-1")`.
  - `json: z.boolean().default(false)` — switches stdout output to JSON.
  - `help: z.boolean().default(false)`.
- `runBacktestFromCli(args, deps): Promise<BacktestCliResult>`.
- `formatBacktestPretty(result): string` — pretty terminal table (metrics + forward-perf matrix + per-trade table).
- `formatBacktestJson(result): string` — single JSON document.
- Pure function: takes `deps = { marketDataService, resolveProfile, now, logger }`. Easy to unit-test.
- `BacktestCliResult` shape:
  ```ts
  {
    run: {
      profile: { id, name },
      strategyVersionId,
      randomSeed,
      startedAt, completedAt,
      barsBySymbolCount,
      signalsCount,
      rejectedSignals,
    },
    metrics: BacktestMetrics,
    forwardPerformance: ForwardPerformanceTable,
    trades: BacktestTradeResult[],
  }
  ```
- **Files:** `apps/web/lib/trading-engine/backtest-cli.ts` (new), `__tests__/backtest-cli.test.ts` (new).
- **Verify:** Vitest covers arg parsing (defaults, validation), pretty format snapshot, JSON shape snapshot, walk-forward aggregation.

#### Task 3.2: `run-backtest.ts` — terminal entry point

- Parse `process.argv` into `BacktestCliArgsSchema`.
- Resolve profile via `trading-profile-repository` (no user scoping needed).
- Build a synthetic sandbox account from `balance` (no DB write — just an in-memory object passed to `evaluateRiskDecision`).
- Call `runBacktestFromCli(...)`.
- Print pretty output to stdout by default; `--json` switches to JSON.
- Exit `0` on success, `1` on validation error, `2` on engine error.
- `--help` / `-h` prints usage and exits `0`.
- Errors go to stderr (so `--json` stdout stays clean for piping).
- **Files:** `apps/web/scripts/run-backtest.ts` (new).
- **Verify:** Manual: `--help` works; real Yahoo-backed run prints summary; `--json` produces parseable JSON.

### Phase 4 — Walk-forward wrapper (CLI flag)

#### Task 4.1: `--walkForward=<trainSessions>` mode

- When `--walkForward=N` passed, call `splitWalkForwardSessions(sessions, N)` (already exists) and run one `runReplayBacktest` per window.
- Aggregate `perWindowMetrics: Array<{ train: sessionDateRange, test: sessionDateRange, metrics: BacktestMetrics }>`.
- Pretty output prints per-window metrics + aggregate (mean/min/max across windows for each scalar).
- JSON output includes the per-window array alongside the aggregate.
- **Files:** `apps/web/lib/trading-engine/backtest-cli.ts` (extend), `__tests__/backtest-cli.test.ts` (extend).
- **Verify:** Unit test with 5 sessions, `trainSessions=2`, expect 3 windows, 3 results aggregated.

## Success Criteria

- [ ] `pnpm tsx apps/web/scripts/run-backtest.ts --help` prints usage and exits `0`.
- [ ] `pnpm tsx apps/web/scripts/run-backtest.ts --profile=DEFAULT_TSX_INTRADAY.v1 --balance=100000 --symbols=SHOP.TO --from=2026-09-01 --to=2026-09-05 --interval=5m` prints a pretty metric summary and exits `0`.
- [ ] Same command with `--json` prints a single parseable JSON document on stdout; logs go to stderr.
- [ ] `--walkForward=3` runs anchored walk-forward and prints per-window metrics.
- [ ] No DB writes occur (verified by absence of any `prisma.*.create` calls in the CLI path).
- [ ] Re-running with identical args produces byte-identical metrics (deterministic contract).
- [ ] No existing test in `__tests__/backtesting.test.ts` or `__tests__/rules-analysis.test.ts` is modified or deleted.

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Yahoo Finance rate-limits or returns incomplete intraday data | Catch fetch errors per-symbol, skip the symbol, log a warning to stderr, continue. Don't fail the whole run because one symbol is missing. |
| Yahoo intraday history is limited (~60 days for 5m bars) | Document `--from` / `--to` constraint in `--help` output. Fail with a clear message if range exceeds Yahoo's window. |
| Lookahead re-enters via `availableVolumeShares` reading exit-bar volume | Use entry bar's volume only. Document in `historical-replay.ts`. |
| `validatePointInTime` rejects historical signals because timestamps predate "now" | Already handled — `validatePointInTime` checks timestamps relative to the signal itself, not wall clock. (Confirmed at `backtesting.ts:180`.) |
| Yahoo adapter returns timezone-naive timestamps → DST boundary errors | Use `getTorontoSessionDate()` from `rules-analysis.ts:232` as the canonical session boundary; convert all bar times to UTC before sorting. |

## File-by-file change summary

| Path | Action | Why |
|---|---|---|
| `apps/web/lib/trading-engine/backtesting.ts` | edit | Add `benchmark` config, replace hard-coded `0.0000` benchmark return |
| `apps/web/lib/trading-engine/forward-performance.ts` | unchanged | Already complete |
| `apps/web/lib/trading-engine/historical-replay.ts` | create | Synthesize `ReplaySignal[]` from Yahoo bars |
| `apps/web/lib/trading-engine/backtest-cli.ts` | create | Pure orchestration: parse args, build input, call engine, format output |
| `apps/web/lib/trading-engine/__tests__/historical-replay.test.ts` | create | Unit tests |
| `apps/web/lib/trading-engine/__tests__/backtest-cli.test.ts` | create | Unit tests |
| `apps/web/lib/trading-engine/__tests__/backtesting.test.ts` | edit | Add benchmark assertions |
| `apps/web/scripts/run-backtest.ts` | create | CLI entry point |
