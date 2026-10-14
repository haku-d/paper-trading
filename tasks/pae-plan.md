# PAE v1.2 implementation plan

## Scope and authority

Source: `tasks/pae-strategy-v1.2.md` (unchanged copy of the approved external v1.2 research/deployment specification).

Implement in thin slices. First delivery is a pure, read-only pressure/base detector, NOT a profitability backtest, entry strategy, broker adapter, or live enablement. Existing chart/replay code remains unchanged because its generic `Bar.time` does not establish PAE end-label, auction exclusion, or historical receipt-time semantics.

## First-slice contract

- `lib/trading-engine/pae-contracts.ts`: explicit end/receipt Unix-second timestamps, continuous-session quality, authoritative session bounds/opening price, result states and candidate rejection reasons.
- `lib/trading-engine/pae-detector.ts`: `detectPaeBase(input)` evaluates one symbol/session and one IMMEDIATE/DELAYED mode as of an explicit timestamp; no I/O or orders.
- Bars are supplied in original publication order. Do not sort/fix missing or out-of-order history. Detector requires the opening bar and contiguous five-minute bars through each decision.
- Only bars with `max(endTime + 1, receivedTime) <= asOf` may affect results. A bar received before its end is invalid, not a completed bar. Unknown/unpublished future bars cannot alter prior results.
- Invalid OHLCV, auction-contaminated, synthetic, halted, duplicate/out-of-order or missing bars before base selection cancel the session with an audit reason. After a base is frozen, this slice stops: later signal invalidation belongs to the signal slice.
- Running-high pressure uses 09:45–11:30 ET completed bar ends. Exact thresholds use the existing Decimal implementation, not floating-point epsilon tolerances.
- IMMEDIATE evaluates t+1..t+6 only. DELAYED evaluates all 19 windows through t+24, selecting the earliest passing window. Each requires its own six preceding same-session bars. Incomplete reference history rejects the candidate without borrowing yesterday.
- A prefix with no definitive outcome remains WAITING_FOR_PRESSURE/SEARCHING_BASE; do not label missing trailing observations as failed setups. NO_PRESSURE requires observing the pressure interval end; NO_BASE requires completion of the final permitted candidate.
- Authoritative schedule, opening trade provenance, historical eligibility and point-in-time receipt data are upstream adapter responsibilities, NOT guaranteed by this detector or the existing generic Yahoo loader. Tests use explicit session fixtures; no default calendar is silently substituted.

## Commands (from apps/web)

```sh
pnpm test lib/trading-engine/__tests__/pae-detector.test.ts
pnpm test:coverage lib/trading-engine/__tests__/pae-detector.test.ts --coverage.include=lib/trading-engine/pae-detector.ts
pnpm type-check
pnpm test
```

Build is `pnpm build`, but it runs database migrations and seeding; do not run it as a read-only validation step. Existing lint script uses `next lint`; verify compatibility before relying on it. No new dependencies or package scripts are required.

## Ordered deliveries

1. Detector contract + tests + read-only implementation, candidate audit and causality checks.
2. File-backed historical data adapter/audit and CLI detector replay; audit at least 50 real randomly selected sessions. Generic OHLC history stays provisional until its provenance meets v1.2. See `apps/web/docs/pae-history-replay.md` and the synthetic example for the strict dataset format. No automatic Yahoo data certification or provider fetching is performed.
3. Independent R/B signal windows, invalidation and prior-20-session volume references.
4. Quote-aware order planning, fee-aware sizing, partial fills, latency and deterministic exit ledger.
5. Independent research controls and reproducible chronological reports; candidate selection before final testing.
6. Capital-constrained portfolio replay and statistical/economic promotion gates.
7. Isolated paper adapter, monitoring and broker failure drills.
8. Signed deployment manifest and explicitly approved supervised canary. Live stays disabled until all gates pass.

## Historical replay slice

- `pae-history.ts`: strict `pae-history.v1` input, START/END normalization, explicit recorded/reconstructed receipt policies, original-row order and whole-observable-session audit, including post-detector corruption.
- `pae-replay-cli.ts` / `scripts/replay-pae-history.ts`: deterministic raw UTF-8 hash, single/both-mode reports, explicit asOf, no database/provider/broker integration, fixed provisional/ineligible verdict.
- `pae-history-file.ts`: <= 32 MiB bounded regular-file reads, fatal UTF-8 validation, network/device/ADS/DOS path refusal, no symlink/junction following. Operators remain responsible for local drive mounts and preventing concurrent path replacement.
- Schema/provenance parsing does not prove data authenticity; file-backed replay is delivered separately from the still-open 50-real-session manual audit.

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-history.ts --input=docs/pae-history.example.json --json
pnpm test lib/trading-engine/__tests__/pae-detector.test.ts lib/trading-engine/__tests__/pae-history.test.ts lib/trading-engine/__tests__/pae-replay-cli.test.ts lib/trading-engine/__tests__/pae-history-file.test.ts
```

## Signal-selection slice

- `pae-signal-contracts.ts` / `pae-signals.ts`: independent first R/B selection, six contiguous post-base bars, invalidation-before-evaluation, observed-close expiry and immutable selected variants. Quote admission and execution are explicitly absent.
- `pae-volume-baseline.ts`: exact 20-calendar-date local-clock references, DST-safe matching, decision-time receipt checks and no replacement of missing sessions/slots. Numeric mean is reporting-only; an exact decimal string and local high-precision comparison preserve boundary correctness without changing global Decimal settings.
- Historical records optionally declare entry-level `priorSessionDates`; absence blocks B volume confirmation, not R. Calendar provenance remains external and unverified. No dates are inferred from sparse history.
- Existing replay base fields are preserved. Additive signal results and status aggregates do not imply fills, costs, risk approval or profitability.

From `apps/web`:

```sh
pnpm test lib/trading-engine/__tests__/pae-signals.test.ts lib/trading-engine/__tests__/pae-volume-baseline.test.ts
```

## Entry planning and configurable fee slice

- `pae-fees.ts`: explicit versioned buy/sell fixed, per-share, notional-bps and minimum charges, including all-zero schedules. No missing-config zero fallback. Per-order all-in fees round up once; unsupported tariffs need a matching model before promotion.
- `pae-entry-config.ts` / `pae-entry-planning.ts`: strict prepared-input schemas, first valid quote, fixed five-second deadline, supplied tick band, frozen levels, exact net reward/risk and bounded largest whole-share sizing. Nonnegative-fee capacity is monotone; rounded fee-aware RR is searched downward, not binary-searched.
- Invested plus reserved capital includes the full new cash reservation (notional, buy fees, buffer). Existing `grossExposure` means marked invested capital plus old pending CASH reservations. Cash input is already net of those old reservations.
- Configurable fees do not waive spread, slippage, capital, risk or provenance constraints. Conservative policy defaults may be used; policy overrides cannot relax the written limits.
- `scripts/plan-pae-entry.ts` evaluates a prepared selected snapshot and quotes independently of the history replay. It emits frozen `researchOnly` proposals with `executionAuthorized: false`; no durable attempts or funds are consumed.
- Input format and zero/nonzero examples: `apps/web/docs/pae-entry-planning.md`. The included zero-fee fixture is synthetic, not actual broker/exchange/account evidence.

From `apps/web`:

```sh
pnpm exec tsx scripts/plan-pae-entry.ts --input=docs/pae-entry.zero-fees.example.json
pnpm test lib/trading-engine/__tests__/pae-fees.test.ts lib/trading-engine/__tests__/pae-entry-planning.test.ts
```

Partial IOC fills and isolated accounting are now delivered by the research execution slice below. Global mutable portfolio ledgers and broker safeguards remain separate later work; no real trade fill or live approval is inferred.

## Research execution-simulation slice

- `pae-execution.ts` / `pae-execution-contracts.ts`: rerun prepared admission, one limit IOC at execution-time ask plus configured ticks, no chasing/clipping; partial-fill economics and coordinated recovery; immutable levels/actual-fill R; acknowledged targets, BID gap stops, time/session exits and unresolved residual exposure.
- Quote payloads are validated when observable. Receipt order is not repaired; equal receipts use event-time/update-ID/stable-row proxy ordering before scheduled exits. Each source update's displayed bid liquidity is consumed once across competing exits.
- `pae-execution-ledger.ts` plus cumulative-notional fee API: isolated in-memory cash/reservations/position/P&L, exact cumulative ticket fees, incremental partial charges and separate mixed-exit tickets. No DB/broker/durable ledger writes.
- Marked daily emergency/drawdown actions use a frozen external-portfolio baseline plus this trade's delta, including realized losses after flat. Global arbitration, changing external holdings, settlement and multi-opportunity entry blocking still require portfolio replay.
- `pae-execution-cli.ts` / `scripts/simulate-pae-execution.ts`: bounded local UTF-8 input, exact-byte hash, deterministic provisional report. Runbook and explicitly synthetic zero-fee fixture: `apps/web/docs/pae-execution-simulation.md`.
- Model boundaries: top-of-book proxy, explicit assumed latency/ack outcome, simulated atomic OCO coordination, no depth/queue/broker sequence proof. All execution/promotion authorization flags remain false.

From `apps/web`:

```sh
pnpm exec tsx scripts/simulate-pae-execution.ts --input=docs/pae-execution.synthetic.example.json
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

Historical signals/admission/execution are now composed by the independent research slice below; the shared-account software replay is also delivered below. Real-data/manual QA and portfolio performance/evidence gates stay open.

## Independent historical event-study slice

- `pae-research-config.ts` / `pae-research-contracts.ts`: versioned `pae-research.v1`, explicit candidate, isolated initial cash, fees/policy/execution options, per-session tick/quote declarations and preregistered chronological boundaries. Baseline split lengths are 12/6/6 months; alternatives require an explicit registration ID. Manifest labels/hashes remain unverified evidence.
- `pae-research.ts`: derives selected signals from historical records, prepares first-quote admission, runs existing execution and retains full session audit/detector/signal/entry/fill/ledger output. Earlier records can supply B references; later-stage outcome payloads are withheld before historical adaptation. DEVELOPMENT/VALIDATION only; FINAL is rejected.
- `pae-research-admission.ts` / `pae-quote-ordering.ts`: first-terminal admission is immutable. Admission/execution share metadata-first same-receipt ordering; later corrupt payloads cannot erase earlier fills under raw-row permutations. Decreasing receipt timestamps still fail closed.
- `pae-research-summary.ts`: completed-only exact CAD/R expectancy, fees, wins/losses, profit factor, holding duration, opportunity-order streaks and symbol totals. Flat filled data-error losses remain counted; unresolved trades and missing risk denominators remain disclosed. No synthetic shared-account equity curve/compounding or promotion verdict.
- Bounded local-file CLI/runbook/example: `scripts/replay-pae-research.ts`, `apps/web/docs/pae-research-replay.md`, `apps/web/docs/pae-research.synthetic.example.json`. Every opportunity resets isolated starting capital; simultaneous studies can exceed actual account capacity. No portfolio/settlement/controls claim.

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-research.ts --input=docs/pae-research.synthetic.example.json
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

The shared-account software replay below now supplies reservations, arbitration and account policy. Next: controls/cohorts/stresses/statistical evidence and a separately guarded final-test workflow. None of the real-data/promotion gates is fulfilled by a synthetic replay.

## Shared-account chronological portfolio slice

- `pae-portfolio-contracts.ts` / `pae-portfolio-config.ts` / `pae-portfolio.ts`: one declared combination, DEVELOPMENT/VALIDATION only, initially flat shared account; merge quote cursors and execution timers, size against already-observed account state and arbitrate signal availability then ASCII symbol. No independent future trade sizing or cash reset.
- `pae-execution.ts` now exports an incremental replay over the same mechanics used by `simulatePaeExecution`; no parallel fill model. Portfolio mode owns global marked-risk actions while preserving local fill economics/protection and once-per-update liquidity. Wrapper regressions remain passing.
- `pae-portfolio-ledger.ts`: idempotent actual cash deltas, full pending reserves, risk/exposure/position constraints, bid/closing-fee equity, stale/unknown mark gates, session-start equity, persistent high-water/drawdown suspension and daily entry/emergency latches. Explicit immediate proceeds reuse or Toronto-fill-date declared releases; no missing-release cash fallback.
- Receipt-order cursors retain future rows as barriers. Canonical stream fingerprints validate update IDs even before admission/engine creation. Known source errors suspend before new orders while preserving prior fills. Zero-latency execution uses the latest submission book, not superseded first-quote evidence.
- `pae-research-history.ts` is shared by independent and portfolio replay for causal stage withholding; entry quote classification is shared with the planner. Account series/actions and full trade/session ledgers are retained, including unclosed/overnight exposure.
- CLI/runbook/synthetic three-symbol example: `scripts/replay-pae-portfolio.ts`, `apps/web/docs/pae-portfolio-replay.md`. Observed quotes are bounded at 20,000/run; no continuation checkpoints, verified broker settlement, full-depth/OCO capability or canary-profile certification is claimed. All execution/promotion authorization remains false.

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-portfolio.ts --input=docs/pae-portfolio.synthetic.example.json
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

The first seeded timing control, cohort table and independent frozen-intent stress matrix are delivered below. Remaining controls, stratification/statistical evidence and audited real data still precede guarded final testing, paper adapters/drills and live approval.

## Seeded timing-control and fixed-intent stress slice

- `pae-random-offset.ts`: control 1 from v1.2. Seeded SHA256 rejection-byte draw 1..6 at frozen-base completion, identity excludes future outcomes/mode/variant, no rerolls, causal contiguous data/invalidation and explicit already-observable-at-draw exclusion. Only candle-selection conditions are bypassed; entry geometry, quotes, costs/risk and deadlines remain.
- `pae-research-opportunity.ts` and `buildPaeResearchReplay`: share baseline/control downstream admission/execution and retain exact first-quote prepared entries without changing the existing public baseline report. No duplicate fee/sizing model or forged plan consumption.
- `pae-execution-stress.ts`: fixed 0/1/2 entry ticks and two-tick market exits with intended q/L/S/T/config/deadlines unchanged. Validate original first-quote plan, enforce unique symbol/session/candidate opportunities independently of account labels, reject mixed candidate samples, preserve recovery losses/unclosed exposure and classify no/sparse/data-limited execution without profitability approval.
- `pae-experiment-config.ts` / `pae-experiments.ts`: declared pre-development registration/seed, DEVELOPMENT/VALIDATION only, partial-control comparisons and causal immediate/delayed/neither/pending/data-unavailable cohorts. Audits are evaluated through actual detector decision availability; later irrelevant defects remain in full data audits without rewriting established cohorts.
- CLI/runbook/synthetic example: `scripts/replay-pae-experiments.ts`, `apps/web/docs/pae-experiments-replay.md`. Explicit fees may be zero; baseline entry/exit each one tick. Bounds: 200 evaluated sessions and 40,000 submitted quotes. Detected candle/admission/execution errors return nonzero with reports preserved.
- Scope is independent timing/cost diagnostics, not shared-account counterfactual curves, matched superiority, bootstrap intervals or final testing. Remaining no-pressure support and ordinary-breakout controls need origin-specific contracts rather than weakening the baseline planner. Controls/portfolio-stress/final/authorization completion flags remain false.

From `apps/web`:

```sh
pnpm exec tsx scripts/replay-pae-experiments.ts --input=docs/pae-experiments.synthetic.example.json
pnpm exec vitest run lib/trading-engine/__tests__/pae-
```

The two remaining selectors are delivered below. Next delivery: preregistered stratification, portfolio stress and statistical evidence. Continue obtaining audited real data; synthetic counts/results cannot clear promotion gates.

## No-pressure support and ordinary-breakout control slice

- `pae-control-contracts.ts`: explicit versioned origins, independent selection/session results and level summaries. No fabricated pressure/base detector state, live permission or public validation-bypass flag.
- `pae-base-criteria.ts` / `pae-candle-signal.ts`: canonical exact base and R/B candle evaluators shared with baseline detection; baseline result behavior retained.
- `pae-support-control.ts`: earliest qualified six-bar base completing 10:00–13:30 Toronto, preceding-six references, next-six R candle window, no re-base. Removing pressure does not exclude pressured sessions.
- `pae-breakout-control.ts`: 10:00–14:00 Toronto candidate signals, rolling immediately preceding-six range excluding signal, positive width without base qualification, exact declared preceding-20 same-slot volume and canonical B candle tests. Candidate-low failure continues rolling; first qualifying signal freezes the range even if admission later fails.
- Origin-specific controlled planner/admission/execution wrappers share existing fee/risk/quote/execution cores. Ordinary width may exceed 0.7%; B ask/stop-distance/reward-risk gates remain. Plans/hash identities stamp origin/version; baseline APIs reject origin fields and preserve existing identities/guards.
- Controls replay evidence by causal availability with publication tie order, preserving earliest terminal decisions against late receipts. Admission resolves setup-terminal outcomes at signal availability before examining later quote payloads.
- Experiment reports evaluate each control only against its matching R/B baseline; others are NOT_APPLICABLE with null summary/comparison. Independent summary reports qualified level windows, not invented pressure events. `controlSoftwareCompleted` is true; full controls/portfolio-stress/final/promotion/authorization evidence flags remain false.
- Validation: 1,429 PAE tests/32 suites; scoped strict TypeScript check passes; actual R/B zero/nonzero-fee CLI smokes, exact20 B references, FINAL refusal and help pass. See `pae-validation.md` for coverage and unrelated global blockers.

Next research delivery: preregistered stratification and shared-account counterfactual stress reconciliation, followed by statistical/final-test evidence. No live wiring, DB migrations or broker authorization in this slice.

## Baseline causal replay verification slice

- Reproduce delayed prerequisite/terminal rewriting in pressure detector and baseline/random-offset post-base replay before fixing.
- Extract `pae-bar-replay.ts` shared by all five selection paths. Replay by max(end+1,receipt) with publication-order ties and malformed-time barriers; never repair gaps by candle-end sorting. Signals/control cursors use the same ordered evidence as base detection.
- Align shared bar validation with causal availability; raw receipt inversions during the one-second processing delay must not falsely cancel valid contiguous observations. Preserve duplicate/older-end checks and terminal gaps once successors become usable first.
- Completed 85 regression tests, independent review and full validation: 1,514 PAE tests/33 suites, scoped strict TypeScript zero diagnostics. Raw adapter audits remain unchanged, including receipt-order findings and nonzero experiment exit codes; software causal replay is not source certification.
- Verification runbook: `apps/web/docs/pae-strategy-verification.md`. Repository inventory found no suitable real PAE export; required next input is a local historical dataset path/provider documentation (recorded receipts, continuous-session/quote size and coverage details). No credentials needed in conversation; no real-data or manual-audit gate marked complete.

## Provisional recent Yahoo candles

- Completed bounded read-only Yahoo chart integration for explicit `.TO` symbols, 1–60 days and BOTH/IMMEDIATE/DELAYED. Exact responses remain in local JSON reports; provider terms and privacy restrictions apply. The unofficial endpoint has no API/schema/availability guarantee.
- The CLI performs detector/signal replay only. It does not model quotes/fills/P&L, authorize orders, or feed live/paper systems. Missing previous-20 sessions for B remain unavailable; never backfill older sessions.
- Focused/full PAE suite after this addition: 1,646 tests across 36 suites passed. Safe `BB.TO` 60-day smoke returned exit 2 with 40 session records, 23 audit issues and 38 exclusions. This is not a passing dataset or strategy validation.
- See `apps/web/docs/pae-strategy-verification.md` for exact usage, assumptions and restrictions. Real-data/quote audit, manual review and all research/promotion/live gates remain open.

## Intraday alignment reset

### Current implementation gap

- PAE detector/signals are pure per-session prefix replays, but the Yahoo CLI currently replays **completed sessions only**; it excludes the current incomplete session. This is useful for retrospective candle-signal inspection, not a live intraday runner.
- `watchlist-scanner.ts` still calls `runAutonomousChartSignalForSymbol`, which selects the legacy `detectTradeCandidateSignals` strategy. Its default polling interval is 60 seconds; PAE's entry quote deadline is 5 seconds, so that cadence cannot drive PAE orders.
- The Yahoo adapter is not wired to the scanner. The generic `marketDataService.getBars()` path drops null OHLC rows. Yahoo's current app quote type exposes bid/ask prices but not displayed sizes/update identity; its cache TTL is 15 seconds, exceeding PAE's one-second quote-age limit. Existing PAE plans/execution simulations remain `researchOnly`/`executionAuthorized: false` and do not create orders.

### Intended intraday contract

- Each decision is made from the current Toronto session's causally available completed bars; never use future/current incomplete bars. PAE-R needs only that session's bars. PAE-B additionally requires exactly the preceding 20 declared sessions' same-slot volumes because that is an explicit rule, not a generic previous-day price dependency.
- Replay reports per-session entry signal, data block, no-entry, and incomplete states. `ENTER_SIGNAL` is not an order/fill. An exit is reported as executed only after an explicit paper/research fill model; candle touch alone is not a quote-backed exit.
- Yahoo remains an explicitly provisional signal/replay source. Do not claim it meets trading/investing terms, receipt timing, size, execution or point-in-time data requirements. Do not relax PAE rules to manufacture paper orders.

### Ordered recovery slices

1. **Session-scoped replay output.** Retain per-symbol/per-trade-date audit and action outputs; make current-day prefixes addressable without confusing them with completed-session reports. Keep exact Yahoo payload private. Acceptance: causal-prefix tests; known corrupt/missing rows yield `DATA_BLOCKED`, never a fabricated signal; entry signal output distinguishes selection from order admission; no order/P&L claims.
2. **Yahoo intraday shadow input.** Use the raw Yahoo adapter, not the null-dropping generic bar adapter. Replay only the current session prefix as `asOf` advances, retaining unknown receipt/opening/auction assumptions. Keep PAE-B unavailable unless its exact 20 prior same-slot references exist. Acceptance: prefix stability and late-data regression tests; visible per-session result and audited blockers; no order writes.
3. **Disable legacy strategy for the PAE-selected SANDBOX configuration.** Add an explicit versioned strategy selection rather than silently running PAE beside the legacy entry generator. Until PAE's order path is approved, selected PAE mode is signal-only and legacy entry generation must not act for that configuration. Acceptance: tests prove PAE mode never calls legacy entry/exit/order paths; other configurations retain current behavior.
4. **Execution-data capability gate.** Before PAE paper orders, require source-provided bid/ask prices and whole-share size, event/receipt timestamps, update identity, and freshness compatible with the five-second entry deadline and one-second quote-age policy. Replace/pair Yahoo with a licensed broker sandbox or market-data feed that meets these constraints; no guessed sizes, timestamps, or update IDs. Acceptance: missing/stale/crossed/off-tick quote evidence is a typed block and produces no order.
5. **SANDBOX order bridge.** Consume the exact frozen PAE plan quantity, limit, stop, target, fee schedule, and unique `attemptKey`; atomically prevent duplicate attempts, submit only to an explicitly verified SANDBOX account, reconcile acknowledgements/fills, and manage residual/exit protection. Do not reuse the legacy chart planner, which would re-size/re-price the PAE intent. Acceptance: idempotency, timeout/UNKNOWN, partial-fill, stop/target/time exit, restart and kill-switch tests; LIVE account is rejected at the boundary.
6. **Forward paper evaluation.** Only after data/manual QA and candidate/backtest gates: unchanged configuration, ≥30 sessions and ≥50 filled opportunities, execution-cost reconciliation, no unexplained divergences, and broker failure drills. Sparse samples remain INCONCLUSIVE.
7. **Live remains a separate, disabled stage.** No live adapter/canary until every strategy v1.2 data, statistical, operational, manifest and explicit operator-approval gate passes.

### Checkpoints

- After slices 1–2: the user can inspect chronological intraday PAE entry-signal decisions and data blockers; no orders are possible.
- After slices 3–5: only the explicit PAE SANDBOX path can submit an eligible frozen plan; legacy strategy cannot submit for that configuration; LIVE remains unreachable.
- After slice 6: decide RETAIN/REJECT/INCONCLUSIVE using preregistered criteria, not by tuning on observed sessions.

## Verification and boundaries

Write tests first; verify the red/green cycle, focused coverage, type checking and full suite. Test running-high distinction, pressure endpoints, early-reference rejection, earliest delayed selection, last candidate, immutable base, threshold equality, bad data and future perturbation. Pure code uses real implementations without mocks. No DB/schema/API/UI/worker edits or trading-runner wiring in this slice. No commits without explicit instruction.
