# Todo: Ross Cameron-Style TSX Momentum v3

> Source of truth: `tasks/ross-cameron-momentum-v3-plan.md`. Safety boundary: paper-only; 2% absolute maximum planned risk per trade; v3 normal full-size risk defaults to 1%; new provider integrations and profile activation require explicit approval.

## Phase 1 — Safe profile foundation

- [x] **Task 1: Add the v3 TSX momentum profile template and hard 2% per-trade risk ceiling**
  - [x] Keep current default profile values unchanged; add an independently named, validated v3 template with supported TSX mandate, 1% normal risk, 3% daily-loss threshold, one position, and 50% symbol notional cap.
  - [x] Reject profile risk configurations above 2% per trade; ensure risk evaluation cannot approve an over-limit trade.
  - [x] Add profile and risk tests for defaults, the exact 2% boundary, over-limit rejection, and unchanged legacy defaults.
  - **Verification:** `pnpm --filter web test lib/trading-engine/__tests__/trading-profile.test.ts lib/trading-engine/__tests__/risk-evaluation.test.ts`
  - **Dependencies:** None
  - **Files likely touched:** `apps/web/lib/trading-engine/trading-profile.ts`, corresponding tests, risk validation/evaluation only if schema validation does not cover the runtime boundary.
  - **Estimated scope:** Medium

- [x] **Task 2: Add explicit draft/activation path and CAD sandbox guard**
  - [x] Add an account-scoped v3 preset draft endpoint without changing its current active version.
  - [x] Require explicit activation and verify the selected account is a CAD sandbox account; do not migrate account balances or currencies. Keep v3 activation blocked until strategy gates are implemented.
  - [x] Test draft creation and refusal for incompatible accounts; existing repository tests cover version immutability and account ownership.
  - **Verification:** Focused repository/API tests and profile-version tests.
  - **Dependencies:** Task 1
  - **Estimated scope:** Medium

### Checkpoint A
- [x] Existing profile defaults remain unchanged; the template is separate and not active by this change.
- [x] v3 cannot risk more than 2% per trade at the profile validation/risk-evaluation boundary.
- [x] v3 draft creation is account-scoped and explicit; activation is blocked until implementation readiness is confirmed.

## Phase 2 — Data and candidate discovery

- [x] **Task 3: Prepare the watchlist before open and bound market-data load**
  - [x] Add explicit pre-market preparation opt-in for the 09:00-09:30 Toronto window (07:00-07:30 Alberta) while skipping signal analysis/order execution; existing market-open entry checks remain in force.
  - [x] Cap autonomous screener enrichment at 30 candidates per refresh (at most 91 provider operations per refresh: one screener call plus three per candidate), log that budget, process candidates sequentially with at most three concurrent requests per candidate, retain the five-minute universe cache, and coalesce overlapping ticks per account.
  - [x] Propagate provider 429 errors out of symbol enrichment and apply per-account exponential universe-refresh backoff (1 minute to 15 minutes) after discovery failures.
  - [x] Test pre-market scanning, session boundaries, candidate cap, rate-limit propagation/backoff, and scan reentrancy; open/closed behavior remains covered by existing tests.
  - **Verification:** Watchlist scanner and XTSE calendar tests; provider-mocked load-budget tests.
  - **Dependencies:** Task 1
  - **Estimated scope:** Medium

- [x] **Task 4: Measure current-session rolling volume surge**
  - [x] Compare each completed bar with the median volume of the prior 12 completed bars from the same Toronto session, using the profile's 2m/5m interval.
  - [x] Fail closed when fewer than 12 prior bars exist or when current/baseline volume data is invalid; retain the 4.5x threshold pending paper validation.
  - **Verification:** `intraday-volume-surge` and chart-signal replay tests.
  - **Dependencies:** Task 3
  - **Estimated scope:** Medium

- [x] **Task 5: Define news and float provider contracts**
  - [x] Model source, as-of timestamp, freshness, and explicit unavailable/error states for news and float evidence.
  - [x] Implement fail-closed lane classification and float disagreement comparison; do not equate failed news lookup with “no catalyst.”
  - [x] Defer concrete vendor integrations until vendor approval, licensing/rate-limit review, and secure credential configuration; none selected yet.
  - **Verification:** Contract/validator unit tests and provider-adapter tests once a vendor is approved.
  - **Dependencies:** None for contracts; vendor approval required for integrations.
  - **Estimated scope:** Medium

### Checkpoint B
- [x] No candidate enters when required news/float evidence is unavailable; vendor adapters remain pending approval.
- [x] The volume-surge gate uses only completed prior bars from the current session; no prior-session intraday history is required.

## Phase 3 — Strategy gates and risk state

- [x] **Task 6: Add explicit setup gates**
  - [x] Map supported marker IDs to explicit v3 setup analogues and document unsupported patterns in `momentum-setup-policy.ts`.
  - [x] Add deterministic front-side/HOD-age, VWAP, failed-breakout, 2% chase, 5-second quote freshness, 1% spread, and profile-interval signal-age gates.
  - [x] Enrich generated signals with session VWAP, structural pattern low, trigger price, and explicit failed-breakout state; reject missing evidence.
  - [x] Use structural pattern-low stops; reject (do not widen) stops below 1x ATR or beyond 6% of entry; test boundaries/conflicts.
  - **Verification:** Pure policy tests plus chart-signal entry tests.
  - **Dependencies:** Tasks 1, 4, 5 (provider-dependent gates must fail closed).
  - **Estimated scope:** Medium

- [x] **Task 7: Add lanes, cushion sizing, daily halt, and stopped-symbol lockout**
  - [x] Apply normal 1% risk, 25% starter tier, half-size test lane, and hard 2% per-trade maximum through the existing risk-dollar sizer.
  - [x] Base cushion transitions only on realized P&L for the current session; persist closed-trade realized P&L and stop-out symbols in `DailyRiskState`.
  - [x] Block a stopped symbol for the remainder of its session and enforce the profile's 3% daily-loss halt; test daily monitor and entry blocking.
  - **Verification:** Risk evaluation, daily-loss monitor, reservation, and lifecycle tests.
  - **Dependencies:** Tasks 1, 2, 5
  - **Estimated scope:** Large; split sizing and daily-loss enforcement if either exceeds five files.

- [x] **Task 8: Collect, rank, and execute one concurrent-signal winner**
  - [x] Refactor the autonomous scan boundary so each symbol is analyzed without placing an order; collect completed candidate evaluations for the whole scan cycle before selecting an entry. Preserve exit handling for existing positions and fail closed if collection is incomplete or stale.
  - [x] Apply provider evidence, sequence, momentum, quote freshness, spread, stop geometry, daily-halt, and mandate checks before a signal enters the ranking pool; an ineligible symbol candidate cannot suppress another eligible symbol candidate.
  - [x] Rank lane first, then sufficiently sampled expectancy when supplied; otherwise use the documented pattern priority, confirmed current-session volume surge, verified session gain when available, and deterministic symbol/signal/time tie-breaks. No expectancy history is currently connected, so live-in-paper scans use the conservative fallback until Task 11 supplies tagged outcomes; session gain is left unavailable rather than inferred from `changePercent`.
  - [x] Before submitting the winner, enforce the configured maximum open positions under the account-row lock in risk reservation; retain existing risk/order idempotency. Risk reservations and actual positions both count toward the cap.
  - [x] Test ranking, deferred runner evaluation, scan-level winner selection/fail-closed behavior, risk-reservation position enforcement, and regression suites.
    - **Verification:** Signal-ranking, watchlist-scanner, autonomous runner/paper-engine, and risk-reservation tests (138 focused tests passed; the max-position check runs inside the existing account-row-locked reservation transaction).
  - **Dependencies:** Tasks 4, 6, 7; pattern expectancy evidence from Task 11 is optional for initial fallback-only ranking.
  - **Estimated scope:** Large; split candidate collection/validation from atomic winner reservation/execution if needed.

### Checkpoint C
- [x] Every accepted/rejected signal candidate persists evidence, lane, pattern, ranking inputs/fallbacks, configured risk budget, cap-binding state (or explicit not-allocated status), and reason codes; approved/rejected risk decisions persist effective risk and symbol-cap binding audit.
- [x] Only one eligible winner is submitted per scan cycle, and one position/entry plus the 2% per-trade ceiling hold across concurrent candidates and ticks; PostgreSQL integration verified serialized one-position reservations.

## Phase 4 — Execution and open-position safeguards

- [x] **Task 9: Harden entry order lifecycle and operational interlocks**
  - [x] Cancel unfilled entries after the configured 10-second timeout; cumulative partial-fill protection resizing is already covered by the fill reconciler and tests.
  - [x] On an explicit halted quote, skip simulated order fills without modifying pending/protective orders and log the halt once per symbol; retain the existing kill-switch controls and profile `risk.maxPositions` concurrency limit. Do not add a separate per-minute order cap.
  - [x] Reconcile persisted paper-trade protective-stop coverage on the first account monitor tick and every five minutes; on a protection mismatch, pause pending entry dispatch with an account kill switch and publish an alert. Live-account/broker reconciliation is out of scope.
  - **Verification:** 131 focused order lifecycle, fill reconciliation, kill-switch, concurrent-position limit, and reconciliation tests passed. Project type-check remains failing in 19 unrelated existing files/errors; none are in the Task 9 files.
  - **Dependencies:** Task 8
  - **Estimated scope:** Large; split order lifecycle from halt/reconciliation safeguards.

- [x] **Task 10: Implement exit management and exit-type journal tags**
  - [x] Manage paper positions every five seconds; move stops monotonically at +1.5R to +0.5R and evaluate the +1R/+0.75R-in-60-second spike exit.
  - [x] Flatten by the approved XTSE time cutoff (13:50 Alberta); retain the episode and protective stop if shares remain after flatten submission.
  - [x] Persist `stop`, `profit_lock`, `spike_sell`, `target_2R`, `flatten_1350`, and `error/halt` exit reasons through fill reconciliation.
  - **Verification:** 170 focused tests passed across exit policy/manager, fill reconciliation/engine, observation sweep, lifecycle, profile, XTSE calendar, and order monitor. Regression covers incomplete forced flatten. `tsc --noEmit` still reports 19 errors in unrelated existing files; no diagnostics in the changed observation sweep/test.
  - **Dependencies:** Task 7; cutoff confirmed as 13:50 Alberta time.
  - **Estimated scope:** Large; split exit decisions from order/journal integration.

### Checkpoint D
- [ ] Every entry remains protected through partial fills, restarts, halts, and exits.
- [ ] Forced-flat behavior leaves no overnight position.

## Phase 5 — Learning loop and promotion

- [ ] **Task 11: Extend journal and replay for strategy learning**
  - [x] Add replay trade learning metadata for pattern, Toronto 30-minute time bucket, evidence-derived MAIN/TEST lane, and explicitly unavailable regime/quote-age/cap-binding fields.
  - [x] Add a conservative profile-limit spread/slippage/commission cost model and rejected-signal follow-through outcomes, resolving same-bar stop/target ambiguity as stop-first.
  - [x] Produce pattern expectancy-R, lane, time-bucket, exit-type, and blocked-outcome summaries.
  - [ ] Add historical evidence-backed lane, cap-binding, quote-age, and market-regime tags; add float, chase, and stop-rule studies when corresponding evidence is available.
  - [ ] Add deterministic tests for blocked outcome categorization and stop-first ambiguity; validate cost/cash accounting.
  - **Verification:** Replay/journal/report tests with deterministic fixtures.
  - **Dependencies:** Tasks 5–10
  - **Estimated scope:** Large; implement metrics in independent slices.

- [ ] **Task 12: Backtest, shadow-forward, and gate promotion**
  - [ ] Validate on a point-in-time TSX universe with realistic costs and walk-forward holdout.
  - [ ] Require at least 100 trades overall or 30 per pattern plus later-day walk-forward confirmation before rule promotion.
  - [ ] Keep the profile in paper mode until evidence is reviewed; no live-trading enablement in this task.
  - **In progress:** Replay CLI can select the v3 profile by name, enforces a single `.TO` symbol, checks current-session volume surge against the prior 12 bars, models profile-limit spread/slippage/commission costs, applies cushion/lane risk sizing when valid historical evidence is supplied, and fails closed when news/dual-float evidence is absent. Yahoo OHLC bars do not supply historical bid/ask quotes for chase/spread/freshness or 60-second spike-exit validation; these must remain unavailable until a point-in-time quote source is approved. Momentum profit-lock/spike exits and cross-symbol position selection remain unmodeled.
  - **Verification:** Backtest and shadow-forward evidence reports reviewed by the user.
  - **Dependencies:** Tasks 1–11
  - **Estimated scope:** Large

### Final checkpoint
- [ ] Focused tests and full test suite pass; type-check/build results are recorded.
- [ ] All safety criteria and paper-only boundaries are verified.
- [ ] No profile is activated without explicit account-level approval.
