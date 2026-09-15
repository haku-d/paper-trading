# Day-Trading Profile Replay Simulator — TODO

Status legend: `[x]` done · `[~]` active next · `[ ]` pending · `[d]` deferred · `[!]` known limitation

## Actual goal

Test the efficiency of a trading profile such as `apps/web/trading-profile/v18.json` by replaying one completed trading day for one or more symbols **bar by bar**, after market close.

The replay should simulate the autonomous trading engine as if the worker had been running live during that day:

1. Load all intraday bars for the selected symbol/day after market close.
2. Start from an initial paper portfolio/account state.
3. For each historical bar in chronological order:
   - expose only data available up to that bar,
   - run the same rule-based analysis path used by the worker,
   - apply the selected trading profile unchanged,
   - decide whether the engine would wait, enter, hold, exit, or reject,
   - update simulated orders, positions, cash, risk, and P/L.
4. Produce a timeline showing every bar-level engine decision and the final day result.

This is **not** AI prediction. It is deterministic simulation of the rule-based autonomous engine.

## What success looks like

For a command like:

```bash
pnpm --filter web exec tsx scripts/replay-trading-day.ts \
  --profile=apps/web/trading-profile/v18.json \
  --symbol=SHOP.TO \
  --date=2026-09-15 \
  --balance=100000 \
  --interval=5m
```

The output should answer:

- Which bars caused the engine to wait, watch, trigger, enter, hold, stop, target, or time out?
- Which profile gates blocked trades?
- Was a trade opened?
- Was a trade exited?
- What was the realized/unrealized P/L?
- What was the max adverse/favorable excursion?
- Did risk limits block any entries?
- Did the profile behave efficiently for that day?

## Important distinction

The earlier `evaluate-shadow-forward.ts` work is useful for real live-forward evidence, but it is **not enough** for this requirement because it does not replay autonomous engine state on every bar.

The active work is now the **single-day autonomous replay simulator** below.

---

## Phase A — Replay contract

### Task A.1: Define replay inputs and output shape

- [x] Add a typed input contract for a single-day replay:
  - `profile` snapshot,
  - `symbol`,
  - `date`,
  - `interval`,
  - `initialBalance`,
  - fill/cost model,
  - intraday/daily bars.
- [x] Add a typed output contract with:
  - run metadata,
  - per-bar timeline rows,
  - simulated trades,
  - final portfolio summary.
- [x] Timeline rows include decision labels such as `WAIT`, `REJECT`, `ENTER`, `HOLD`, `EXIT_STOP`, `EXIT_TARGET`, `EXIT_TIME`.
- **Acceptance:** output is JSON-serializable and can represent a no-trade day, one-trade day, and rejected-entry day.
- **Files:** `apps/web/lib/trading-engine/day-replay.ts`, `apps/web/lib/trading-engine/__tests__/day-replay.test.ts`.

### Task A.2: Build point-in-time bar slicing

- [x] For bar `i`, analyzer input includes only bars `0..i`.
- [x] Daily/mandate data excludes daily bars at or after the decision bar timestamp.
- [x] Context builders clone bars so later mutation cannot alter already-built contexts.
- [x] Entry fill must occur no earlier than the next executable bar/price after the decision. *(Phase C.1)*
- **Acceptance:** modifying bars after `i` cannot change the decision context at `i`.
- **Verify:** unit tests mutate future bars and assert earlier contexts are unchanged.

---

## Phase B — Simulate worker decision loop

### Task B.1: Reuse the production rules-analysis path per bar

- [x] Add pure classifier that maps rules evidence to replay decisions: `WAIT`, `WATCH`, `REJECT`, `ENTER`.
- [x] For each bar, call the same rules analyzer used by `runShadowAnalysisForSymbol` / worker scanning.
- [x] Use the supplied profile unchanged; do not widen entry windows or loosen gates.
- [x] Preserve scanner/setup/quality evidence on every timeline row.
- [x] If no setup triggers, classify as `WAIT`/`WATCH` with reasons.
- **Acceptance:** a synthetic fixture with a known trigger emits an `ENTER` candidate only on the expected bar.
- **Likely files:** `day-replay.ts`, `rules-analysis.ts` only if a small shared helper is needed.

### Task B.2: Simulate hard-gate context instead of reading DB state

- [x] Replace DB-backed `buildTradingEngineHardGateContext` with simulated state for replay timeline generation.
- [x] Track open/pending position state in memory after an `ENTER` decision.
- [x] Feed simulated `hasOpenPosition`, `hasActivePlanOrEntry`, and sandbox context into the same quality gate inputs the worker uses.
- [x] Render later bars as `HOLD` instead of repeated `ENTER` decisions while simulated position state is open.
- [x] Add cooldown/duplicate signal tracking beyond open-position state.
- **Acceptance:** after an entry is open, subsequent bars for the same symbol produce `HOLD` or duplicate/open-position rejection, not repeated new entries.

### Task B.3: Simulate autonomous entry planning and risk approval

- [x] Use production `evaluateRiskDecision` for replay entry candidates.
- [x] Apply `riskPerTradePct`, max positions, daily loss, drawdown, exposure, liquidity participation, and cash limits through the production risk policy.
- [x] On approval, create a simulated entry order/trade object in memory with entry, stop, target, quantity, risk amount, and buying power.
- [x] On rejection, convert the candidate row to `REJECT` and preserve production risk reason codes.
- [x] Wire full deterministic trade-planning contract once execution/fill simulation is added.
- **Acceptance:** risk rejection reasons match production reason codes where applicable.

---

## Phase C — Simulate execution, hold, and exit

### Task C.1: Entry fill model

- [x] Fill approved entries using next executable bar plus configured spread/slippage/commission assumptions.
- [x] Respect volume/participation limits.
- [x] Record rejected/unfilled entries explicitly.
- **Acceptance:** no fill can use a price from before the entry decision.

### Task C.2: Hold-state replay

- [x] While a position is open, every subsequent bar records `HOLD` with current unrealized P/L, MAE, MFE, stop distance, and target distance.
- [x] Simulated portfolio equity updates on each bar.
- **Acceptance:** timeline shows continuous position state until exit.

### Task C.3: Exit simulation

- [x] Exit on stop, target, profile observation timeout, continuation-gate timeout, or end-of-day forced exit according to production profile semantics.
- [x] If stop and target touch in the same OHLC bar, use a documented conservative ordering rule.
- [x] Apply exit costs and update realized P/L.
- **Acceptance:** tests cover stop, target, timeout, end-of-day, and same-bar ambiguity.

---

## Phase D — CLI and reporting

### Task D.1: Add replay CLI

- [x] Add `apps/web/scripts/replay-trading-day.ts`.
- [x] Support:
  - `--profile=<path|DEFAULT>`
  - `--symbol=<ticker>`
  - `--date=YYYY-MM-DD`
  - `--balance=<cad>`
  - `--interval=1m|5m|15m|30m|1h`
  - `--json`
- [x] Fetch bars after market close using existing `marketDataService.getBars`.
- [x] Filter bars to the requested Toronto trading session.
- **Acceptance:** command prints a readable timeline and summary for one symbol/day.

### Task D.2: Report profile efficiency

- [x] Summary includes:
  - total trades,
  - wins/losses,
  - realized P/L,
  - unrealized P/L if any,
  - max drawdown,
  - max adverse/favorable excursion,
  - number of rejected entries by reason,
  - time spent waiting/holding.
- [x] If no trades occur, report the dominant blockers rather than implying failure.
- [x] Verdict should be `GOOD_DAY`, `BAD_DAY`, or `INCONCLUSIVE_SAMPLE`, never global `PASS`/`FAIL` from one day.
- **Acceptance:** one-day replay explains behavior even when no trade is taken.

---

## Phase E — Multi-symbol/day expansion

These are useful after the one-symbol/day replay is correct.

- [ ] Replay multiple symbols for the same day with shared portfolio state.
  - [x] CLI can batch multiple symbols as independent per-symbol runs.
  - [ ] Core replay still needs true shared cross-symbol portfolio/order state.
- [x] Replay multiple historical days sequentially.
- [x] Compare `v18.json` against a candidate profile on the same replay days.
- [x] Add aggregate metrics across days.

---

## Existing related work

### Already implemented

- [x] Existing live shadow-analysis path persists `TradingEngineAnalysis` records.
- [x] Historical Yahoo loader and backtest CLI exist, but they are not yet an accurate autonomous worker replay.
- [x] `evaluate-shadow-forward.ts` can evaluate persisted shadow decisions after future bars arrive.
- [x] Type-check is clean.

### Useful but not sufficient for this requirement

- [x] `shadow-forward-evidence.ts`
- [x] `shadow-forward-gatherer.ts`
- [x] `evaluate-shadow-forward.ts`
- [x] `tasks/shadow-forward-runbook.md`

These support live-forward evidence, not after-close bar-by-bar autonomous replay.

---

## Known pitfalls to avoid

- [!] Do not use the current Yahoo quote as if it were the historical quote for earlier bars.
- [!] Do not analyze the whole day once and call it a replay.
- [!] Do not reset portfolio state for every bar.
- [!] Do not allow repeated entries while a simulated position is already open.
- [!] Do not use future bars to decide an earlier entry.
- [!] Do not declare a profile globally effective from one symbol/day.

---

## Verification commands

```bash
pnpm --filter web test -- lib/trading-engine/__tests__/day-replay.test.ts
pnpm --filter web type-check
```

## Next action

Finish true Phase E shared portfolio replay by adding a core multi-symbol replay contract that interleaves bars across symbols and applies one shared cash/risk/open-position state across the day.
