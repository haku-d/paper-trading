# Trading Engine V2 — Detailed Implementation Plan

Prepared for the no-trade investigation on October 8, 2026 (Calgary). This plan updates the earlier recovery plan using the supplied investigation report and `summary.jsonl`. It specifies implementation work; it does not claim that the work has been executed or deployed.

## 1. Objective and evidence

Repair deterministic inconsistencies, prove that eligible candidates can complete the sandbox lifecycle, and explain natural no-trade periods using reproducible evidence. Success is correct, observable execution—not a minimum number of daily trades.

The attached summary has 24 unique runs: BB.TO, ATH.TO, MU.TO, WCP.TO, BTE.TO and BTO.TO across four Toronto sessions. Every process exit code is zero, every summary reports 78 bars, and all report zero trades. Process success does not mean a trade gate passed.

| Reason | Occurrences | Runs with reason |
|---|---:|---:|
| SCORE_INELIGIBLE | 206 | 23/24 |
| REWARD_RISK_BELOW_MINIMUM | 152 | 24/24 |
| STOP_DISTANCE_BELOW_MINIMUM | 129 | 24/24 |
| REGIME_HISTORY_INSUFFICIENT | 105 | 24/24 |
| ATR_UNAVAILABLE | 75 | 24/24 |
| INSUFFICIENT_BARS | 75 | 24/24 |
| ENTRY_OUTSIDE_SESSION_WINDOW | 70 | 24/24 |
| STOP_DISTANCE_ABOVE_MAX_ATR | 56 | 15/24 |
| STOP_DISTANCE_OUTSIDE_ATR_RANGE | 56 | 15/24 |
| ENTRY_AFTER_FORCED_EXIT_CUTOFF | 30 | 19/24 |
| SIGNAL_BELOW_THRESHOLD | 29 | 15/24 |
| REGIME_GATE_FAILED | 17 | 6/24 |
| GAP_EXCLUDED | 11 | 1/24 |
| LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL | 4 | 4/24 |
| REGIME_HOSTILE_NO_ENTRY | 4 | 2/24 |

These are overlapping reason occurrences, not unique candidates, first blockers, or percentages of all opportunities. The summary lacks experiment/profile/commit provenance and numerical gate evidence. Its R:R and data-success results contradict parts of the report, so its experiment stage is unresolved. Do not label it post-fix without evidence.

The original source remains available; updated source/test results described in the report were not supplied. The original feature builder still shows fractional ATR and structural placeholders. Obtain the actual updated diff before reimplementing fixes already present in the full repository.

## 2. Boundaries and decisions

- Preserve original source/configuration and incident outputs; do not overwrite them.
- Keep risk limits, hostile-market policy, data freshness, and corporate-action safeguards effective. Increasing risk does not fix inactivity.
- Resolve the 2R versus 2.25R conflict explicitly. Until the authoritative strategy requirement is checked, carry two named research variants; do not silently change the active profile.
- Keep the ATR floor unchanged for the first correctness comparison. Unit conversion and lowering a floor are separate changes.
- Do not declare implementation complete because a mocked executor returns ENTRY_CREATED.
- Exit management must run independently of entry gating and rollback.
- File paths below refer to the full repository's `apps/web/lib/trading-engine/` layout described in the report; confirm actual paths before editing.

Required additional source: scorer, ATR helper, profile schemas/repository, gap/regime modules, chart-quality/signal selection, planner, paper engine, loss monitors, scheduler/call sites, Prisma schema, updated tests, experiment profiles, and raw timelines. Missing source is a dependency for verification—not a reason to invent contracts.

## 3. Work package 1 — Establish a trustworthy baseline (P0)

### Changes

1. Preserve `summary.jsonl` and the report as separate incident inputs. Reconcile whether the HIVE/AQN failures were separate attempts, replacements, or report errors. Count attempted, completed, failed and unique runs independently.
2. Inspect the actual worker call chain. The supplied dispatcher routes to `runV2AutonomousChartSignalForSymbol`, which calls `decideV2Entry` and then the paper engine. It does not invoke the standalone service `runV2AutonomousChartSignal`. Also identify any shadow-analysis entry route.
3. Export the active DB snapshot, feature flag, selected strategy, deployment commit, account mode, actual point-in-time universe, worker schedule, positions, pending orders/reservations and loss-lock state.
4. Match every reported change to a commit/diff and test result. Separate changed source, deployed source, active configuration and research-only overrides.
5. Repair mismatched profile/version identifiers at import/activation. Original `v37.json` has a v37 snapshot ID but v36 envelope/name. Create a coherent successor; retain historical identity.

### Suggested experiment manifest

Each experiment must record: `experimentId`, `parentExperimentId`, code commit and dirty-diff hash if applicable, full normalized profile snapshot/hash, strategy/policy IDs, override values, dataset hash, provider provenance, clock/timezone, symbols/sessions, account balance and fill assumptions. Add per-run `runId`, symbol, session and status. Never store secrets in manifests.

Write structured errors, not only a zero-trade text summary. Emit failed runs with error category and detail; never silently replace symbols or omit failures.

### Acceptance

- Manifest plus run inventory reconstructs the exact sample and configuration.
- All 24 supplied rows are accounted for; no claim of two failures within those rows remains.
- One sampled worker job proves which runner and profile it actually used.
- Baseline reproduction is marked exact, partial or unavailable depending on retained fixtures. Missing historical quotes must not be substituted with current live quotes.

## 4. Work package 2 — Candidate evidence and gate diagnostics (P0)

### Changes

Instrument dispatcher/integration/replay/journal with a shared decision record. Suggested fields:

```ts
type GateEvidence = {
  gate: string;
  outcome: "PASS" | "FAIL" | "NOT_EVALUATED";
  reasonCodes: string[];
  measurements: Record<string, number | string | boolean | null>;
  thresholds: Record<string, number | string | boolean | null>;
};
```

Record job/run/correlation ID, account, symbol, session, interval, signal/setup, trigger bar open and close, decision timestamp, profile hash/version, strategy/policy IDs, snapshot hash, stage reached, final outcome, primary blocker and all diagnostically evaluated failures. Use unique candidate keys scoped to account + strategy + symbol + setup + trigger bar; separate candidates from repeated evaluations.

Persist raw ATR amount, percentage points, scorer inputs/components, reference price, bar count, regime history/status, entry/stop/target, gross and cost-adjusted R:R, stop bps/multiple, spread source, headroom and risk sizing caps. Stable codes and explanation text must be separate.

Execution remains short-circuiting. An optional diagnostic pass evaluates additional pure gates against the same immutable snapshot, with no DB writes, reservation or order side effects. Mark unavailable downstream inputs NOT_EVALUATED. Never manufacture a bracket merely to obtain diagnostics.

Use bounded stage/reason/status dimensions for metrics; keep candidate identifiers and measurements in logs/journal rather than high-cardinality metric tags. Pass the actual profile version to `recordRejectionWithV2`; remove its hardcoded default. Report journal failure operationally. A journal/metric failure after an order is created must not make the execution look safely retryable.

### Funnel and blocker analysis

Track: jobs expected/completed → symbols evaluated → data valid → signals detected → selected → sequence eligible → score eligible → regime/gap eligible → quality eligible → plan valid → risk approved/reserved → order created → filled. Publish denominators per stage.

Count first blockers, independent diagnostic failures, and candidates that pass all available checks except one. This last group identifies whether fixing a gate can plausibly release an entry. Do not add paired ATR/stop codes as independent missed trades.

### Acceptance

- Every evaluated symbol/bar has a terminal decision, including NO_SIGNAL, data error and sequence ignored.
- One rejected candidate can be explained from actual measurements and applicable thresholds.
- Summary generation is derived from records; reason counts reconcile with timelines.
- Retrying a run cannot inflate unique candidate counts or create duplicate entry orders.

## 5. Work package 3 — Repair units and feature contracts (P0)

Targets: `v2-chart-features.ts`, `momentum-score.ts`, ATR helper and their tests.

### Changes

1. Inspect the ATR helper contract. If it returns a CAD price amount, emit percentage points:

```ts
const atrPrice = calculateChartAtr14(completedBars);
// Validate finite positive referencePrice and ATR first.
const atrPct = 100 * atrPrice / referencePrice;
```

2. Use one reference-price policy in replay and production. Document whether it is trigger close or executable quote price. Capture price-chase separately; never mix policies silently.
3. Reject missing/invalid ATR or price explicitly; do not disguise missing input as zero volatility.
4. Use explicit unit names or typed wrappers: price CAD, ATR CAD, percentage points, fractions, basis points and R multiples. Convert once at contract boundaries.
5. Filter to completed bars before ATR, EMA, structure and signals. Reset VWAP to the regular-session open. Do not use an active candle's full OHLCV.
6. Replace structural placeholders only after defining reference-level and bracket semantics. Derive level clarity, prior respect, stop fit, headroom and trigger close from the same completed snapshot/plan. Unknown is not a passing structural condition.
7. Keep RVOL semantics unchanged in the ATR-only experiment; document its denominator. Evaluate an alternative excluding the trigger bar as a separate strategy-feature change.
8. Replace constant participation with actual proposed size/liquidity. Missing spread must retain a source/status flag; any sandbox allowance must be explicit and consistent in scoring and execution quality.

### Tests and acceptance

- ATR 0.05 at price 10 and ATR 0.10 at price 20 both emit 0.5 percentage points.
- Scorer cases immediately below/at/above the real ATR floor behave as specified.
- Missing/NaN/zero ATR, invalid price and insufficient bars have precise errors.
- Multiplying all OHLC prices by a constant preserves percentage-volatility features.
- Future/unclosed bars cannot change the decision.
- Structure fixtures pass/fail based on real levels; no unconditional true remains.
- Repeated identical inputs yield identical output without mutation. Resolve the reported existing immutability/determinism test failures before accepting the scorer suite.

## 6. Work package 4 — One authoritative plan and coherent R:R (P0)

Targets: `trade-planning.ts`, chart quality, `v2-runner-integration.ts`, standalone runner, replay and any rules-analysis planner actually used.

### Changes

1. Write down whether the intended strategy uses fixed 2R or a configured minimum 2.25R. Reject inconsistent active combinations at profile validation; do not discover the conflict repeatedly at execution.
2. Build a structural plan once before execution-quality/risk checks, using trigger/reference, structural invalidation, ATR and actual resistance. Feed the same plan to scoring structure, quality, risk, persistence and replay.
3. Remove unrelated missing-stop/target fallbacks of -3%/+4%, whose combined R:R is approximately 1.33. Missing structural context yields PLAN_INPUT_UNAVAILABLE rather than a fabricated bracket.
4. Eliminate unconditional 2R targets in any configured 2.25R path. For a fixed-2R strategy, use a coherent research profile explicitly; if 2.25R is authoritative, use a compatible target/exit policy only where structure supports it.
5. Distinguish gross bracket R:R from net expected R:R after spread/slippage/fees. Define the configured threshold's basis. Do not quietly convert an existing gross threshold into a net threshold during a bug fix.
6. At the expected fill/next open, recheck entry chase, bracket validity, headroom, R:R and risk. If price changes invalidate the plan, reject; do not widen the stop after fill merely to keep the trade eligible.

### Tests and acceptance

- Exact 2R fails a 2.25 gross minimum and passes a coherent 2R requirement, subject to other gates.
- Target above unsupported resistance is rejected even if arithmetic R:R passes.
- Identical plan prices/units reach quality, risk, stored plan and replay.
- Fill-price movement that breaches the requirement has an explicit reason.
- Experiment summaries contain achieved R:R, required R:R, cost assumptions and policy identity.

## 7. Work package 5 — Stop calculation, precision and upper-bound diagnosis (P0)

Do not treat all 129 lower-bound and 56 upper-bound occurrences as one rounding issue.

### Changes

1. Compare the ATR helper, chart-quality ATR, trigger price, entry price and stop used by each component. Assert matching snapshot/time/units or document legitimate differences.
2. Carry decimal arithmetic through price/stop/target construction; avoid intermediate float conversion where it causes threshold drift.
3. Separate research numeric precision from exchange/broker tick size. Eight-decimal arithmetic is not a valid execution tick rule. Use instrument-provided tick metadata or a documented validated policy.
4. For a long trade, quantize the stop conservatively according to the plan's allowed structural interval, then recompute stop bps/multiple and size. If no tick-valid stop satisfies both structural and configured bounds, reject STOP_NO_FEASIBLE_TICK. Do not apply a generic buffer that violates structural invalidation or the maximum stop.
5. Define floating-point comparison tolerance only for arithmetic noise; express it in price units with a documented bound. It must not permit a substantive breach or replace tick rounding.
6. Emit lower and upper stop reasons separately and log raw/rounded distance, min/max distance, ATR and delta from the boundary.

### Invariant to test

For the supplied research stop `max(ATR, 0.5% of price)`, a candidate satisfying ATR ≥ 0.35% has a stop multiple no greater than about 1.43 before fill drift/quantization. At an ATR floor of 0.20%, the bound is 2.5. A result above 3 must show the different inputs or transformation causing it. At very low ATR, upper-stop failures can legitimately overlap ATR ineligibility.

### Acceptance

- Minimum-boundary fixtures pass after correct quantization; substantive violations still fail.
- Test low-price and high-price symbols, fractional arithmetic, fill drift and infeasible tick intervals.
- Upper-bound cases are explained numerically rather than attributed to an unrelated lower-bound buffer.
- Repaired stop logic cannot increase approved risk beyond the account's caps.

## 8. Work package 6 — Market snapshot, regime and gap gates (P1)

### Snapshot/loaders

Create one immutable symbol snapshot per decision and one cached benchmark snapshot per completed bar. Include regular-session bars, prior completed daily history, quote timestamp, regular-session open, prior session close, and explicit freshness/provider status.

Use Toronto trading-date keys/calendar for open/prior close. Derive today's open from validated session data; do not require an unfinished current-day daily candle to exist. Replace zero-on-error with discriminated statuses. Fail entry eligibility on unavailable required data without preventing exit management.

Corporate-action loader must distinguish verified no events from unavailable coverage. Wire profile exclusion settings instead of always passing undefined; replace the empty-list stub with a real provider/repository adapter and feed-health status.

### Regime

- Pass the configured minimum bars, EMA periods, session-change threshold and validated proxy policy.
- Inspect the classifier to establish whether EMA50 requires 50 bars or supports another documented initialization. Emit required/available bars and readiness.
- Represent UNKNOWN, WARMING_UP and ECONOMIC_NEUTRAL separately.
- If session-only 50-bar history is required, readiness occurs around 13:40 Toronto, leaving about 50 minutes until the 14:30 entry cutoff. Resolve that design intentionally.
- If prior-session warm-up is chosen, use only historical bars known at the decision time for EMA; keep VWAP/opening range session-local. Evaluate this as a separate feature variant.
- Validate proxy metadata and fallback meaning. Do not substitute oil/index symbols indiscriminately.

### Gaps

Evaluate normal regime threshold first, then elevated-gap premium independently whenever the band is elevated. Current code checks the premium only inside a failed-regime branch. Define configured boundaries/inclusivity and effective score threshold once. Missing open/close inputs must not become a normal gap.

### Acceptance

Tests cover market-open/entry-window/forced-exit separately, Toronto/UTC/Calgary hosts, DST, calendar exceptions, missing daily candle, stale data, incomplete benchmark, corporate coverage outage and gap boundaries. A regime-pass candidate below the elevated premium must still be rejected.

## 9. Work package 7 — Profile, risk and lifecycle integration (P1)

### Profile/routing

Resolve the account's active profile once for a sweep; pass the immutable validated snapshot through decisions. Build a setting-to-consumer map. Reconcile generic score 68 versus V2 supportive/neutral 75/80, early-entry settings and scanner session-change fields. The `(1)` rules copy uses daily-change threshold for session change; determine canonical deployed behavior before merging copies. TypeScript casts such as `as never` do not adapt runtime schema versions.

Pure eligibility should return ENTRY_ELIGIBLE rather than TRADE_PLANNED. Eligibility-only calls must not return PLANNED with an empty ID. Clarify and enforce kill-switch intent; recheck under the execution reservation. Reject unintended V1 fallback for accounts explicitly requiring V2.

### Risk

Use a validated shared V2-aware risk contract or explicit typed projection. Apply effective risk budget as the stricter of equity-percentage and absolute CAD limit, with the documented treatment of fees. Honor configurable consecutive-loss limits and reset scope; eliminate hardcoded three when configuration is authoritative.

Size whole shares against stop risk, cash after fees/pending reservations, remaining symbol/sector/gross exposure, remaining open risk and liquidity. Return every cap plus the binding cap. Read sizing evidence from the actual account, not a presumed CAD 3,500 balance; replay's CAD 100,000 account is not production parity.

Use existing transaction/locking/idempotency infrastructure to reserve capacity and persist plan/order/metadata consistently. Two concurrent symbols must not independently consume the same last risk slot. Inspect actual schema; do not invent Order/Plan column names or relations from report shorthand.

### Lifecycle

Verify plan → risk reservation → entry order → fill → protective exit/observation → close → reconciliation. Confirm V2 metadata is stored on the relevant records, not only in a post-entry journal event. Keep exits active while entry data/gates fail. A metrics/journal failure after successful creation cannot cause a duplicate retry. Preserve management of open positions during rollback.

### Acceptance

- Risk uses the actual absolute cap, configured limits and pending commitments.
- Concurrency tests demonstrate atomic capacity protection.
- A real sandbox DB lifecycle creates one coherent trade/order/plan set with correct metadata.
- Same signal retry creates no second exposure.
- No entry gate or rollback disables protective exits.

## 10. Work package 8 — Verification and controlled experiments (P0/P1)

### Test layers

1. Pure unit/property tests: units, exact thresholds, stop rounding, gates, immutability and determinism.
2. Orchestration tests: dependency-controlled market snapshots; verify call arguments and real decision/planner/quality behavior. Mock external I/O, not the core decision being tested.
3. Sandbox DB integration: real validation, persistence, reservation and paper lifecycle; isolated account/test DB with cleanup. Entry success cannot be a mocked constant.
4. Historical parity: same frozen snapshot/profile/clock gives the same gate evidence, plan and size in production decision modules and replay. Document unavoidable fill-model differences.
5. Failure-path tests: provider/journal/metric failure, stale inputs, transaction contention, retry after entry, exit-worker failure and reconciliation.

Record actual repository test commands after inspecting package scripts; do not invent commands or report tests as run in this document. The reported pre-existing failures must be fixed or demonstrated with a precise scoped explanation that does not compromise changed behavior. In particular, nondeterminism cannot be dismissed for a deterministic trading decision contract.

### Experiment order

| Variant | Difference from previous variant | Purpose |
|---|---|---|
| E0 | Archived baseline | Establish actual starting behavior |
| E1 | ATR conversion only | Separate unit repair from strategy tuning |
| E2 | Coherent plan/R:R policy | Quantify bracket mismatch removal |
| E3 | Stop precision/quantization | Verify lower-bound and upper-bound effects separately |
| E4 | Real structural features | Show stricter legitimate filtering rather than hide it |
| E5 | Snapshot/regime/gap corrections | Verify data readiness and independent premium |
| E6 | Production/replay risk/lifecycle alignment | Establish end-to-end consistency |
| E7 | Optional threshold/feature research | Only after correctness and provenance are established |

Ablations may also compare each isolated repair with E0 to expose interactions. Use identical fixture hashes across comparable runs. Research variants must declare their changed policy rather than reuse an ambiguous profile ID.

For every variant report unique candidates, evaluations, stage counts, first blockers, independent failures, single-blocker candidates, plans, orders, fills and open/pending outcomes. For any fills report costs, CAD/R expectancy, drawdown, MAE/MFE and results by setup/regime. Zero trades means no performance estimate.

### Broader research

After the incident's four-session comparison, use at least 20 sessions across the actual eligible universe as a starting diagnostic sample, with chronological training/validation and an untouched holdout. Twenty sessions or a five-session holdout is not automatically sufficient; extend across market conditions and to a meaningful closed-trade sample. Do not tune until enough evidence exists.

The supplied simulator uses one position at a time and incomplete production exits/reservations. Add shared-account multi-symbol replay before evaluating portfolio-level limits or ranking capacity. Model historical spread/slippage/fees and event knowledge honestly; missing fixtures are explicit assumptions.

The existing replay gate requires 30 closed trades, positive expectancy and profit factor greater than 1.2. It does not prove out-of-sample provenance or enforce reported drawdown. Retain strategy-performance review separate from correctness tests; add explicit holdout provenance, risk-limit checks and verified cost-policy handling rather than fabricating positive commissions to satisfy a validator.

## 11. Delivery sequence and ownership

Suggested engineering ownership roles, to be assigned to actual team members:

| Delivery | Owner role | Depends on | Acceptance artifact |
|---|---|---|---|
| PR1: baseline/profile and candidate diagnostics | Engine engineer | Full repo, raw outputs | Reconciled manifest, funnel and effective runtime profile |
| PR2: ATR units and scorer determinism | Engine engineer | ATR/scorer contracts | Unit fixtures and E0/E1 diff |
| PR3: coherent plan and stop math | Engine engineer | Authoritative R:R policy, quality/planner | Bracket boundary fixtures and E2/E3 diff |
| PR4: structural features and data/regime/gap | Engine/data engineer | Snapshot/gap/regime modules | Feature/gate matrix and parity results |
| PR5: risk contract, atomic lifecycle and exits | Engine engineer | DB/engine/loss-monitor source | Sandbox lifecycle/concurrency evidence |
| PR6: historical harness and controlled evaluation | Research engineer | Correct shared decisions | Provenance-backed experiment comparison and holdout results |

Keep fixes separately reviewable; combine only when shared types make separation impractical. Estimates: roughly 1–2 engineering days for baseline/diagnostics, 1–2 for ATR/plan/stop contracts, 2–3 for data/gates, 2–3 for lifecycle/risk, and 2–4 for harness/evaluation. Dependencies, missing source, provider access and existing test failures can extend these estimates; sandbox observation is additional elapsed time.

## 12. Sandbox rollout, rollback and completion

1. Pin a coherent successor profile and strategy commit behind a sandbox-only flag; retain baseline shadow comparison and immutable data.
2. Complete meaningful unit, integration and lifecycle checks before observing natural entries. Never inject eligible test candles into a production feed.
3. Observe at least five completed sessions as an operational starting point. Extend if signals are sparse; passing time is not profitability evidence.
4. Alert on missed scheduled runs, account-wide provider outage, recurrent unexplained ATR ineligibility, eligible candidates producing no plans, failed audit persistence and exit/reconciliation issues. Calibrate alert counts to real schedule/traffic.
5. Roll back new entry logic on duplicate exposure, risk-cap violation, wrong active profile, accepted invalid data, unprotected position or unexplained decision-parity regression. Keep the compatible exit worker and management of existing positions running.

Completion checklist:

- [ ] Report, manifest and run counts agree; baseline/post-fix outputs are distinguishable.
- [ ] ATR percentage points and structural measurements use correct units and completed snapshots.
- [ ] Plan target/exit policy and required R:R agree.
- [ ] Stop lower/upper rejections have numerical explanations; feasible tick-valid brackets pass.
- [ ] Regime readiness is explicit and its interaction with the entry window is documented.
- [ ] Elevated-gap premium is enforced after a successful regime gate.
- [ ] Every profile field is consumed correctly or explicitly unsupported.
- [ ] Required missing market/corporate data cannot be represented as a valid zero/default.
- [ ] Actual profile identity, decision and lifecycle metadata reconcile end to end.
- [ ] Absolute risk, pending capacity and concurrency are enforced consistently.
- [ ] Eligible deterministic fixture completes the real sandbox lifecycle; retries remain idempotent.
- [ ] Exits operate during entry halts and rollback.
- [ ] Every natural no-trade session is explainable from stage-level and candidate-level evidence.
- [ ] Strategy-performance claims remain separate from correctness, with genuine independent evaluation.

## Implementation progress — first increment

- Implemented initial WP1 identity-boundary validation and an unactivated identity-only v38 draft; preserved historical v37 and incident inputs.
- Recorded baseline inventory, source routing, known provenance and missing reproduction/runtime evidence in `tasks/Trading_Engine_V2_Baseline.md`.
- Started WP2 integration diagnostics: resolved rejection profile attribution, scorer/quality numerical evidence, stable codes separate from explanations, and operational audit-error reporting without misclassifying created entries.
- At the end of the first increment, no strategy/risk thresholds were tuned and no profile was activated. Repository v2 schema preservation and scheduled routing were still blockers; subsequent progress is recorded below. Real database/runtime evidence and broader validation remain incomplete.

## Implementation progress — profile, routing and lifecycle increment

- Preserved strict runtime v1/v2 profile contracts through repository/API and shared execution boundaries; pinned profile identity across each default scanner sweep and dispatcher/runner execution.
- Unified v2 structural/tick-valid brackets across quality, risk and planning; persisted actual strategy/regime/gap/exit metadata and repaired rejection journal selectors against the existing Prisma schema.
- Added committed-entry retry recovery, safe reservation compensation, atomic order/lifecycle linkage, and trade-row-locked competing-exit rechecks.
- V2 chart exits now execute before entry gates using completed bars; entry/audit halts do not disable that exit path.
- Verified real trading modules with stateful mocked storage: seven lifecycle tests and **557 tests across 25 focused suites passed**. This is **not PostgreSQL sandbox/concurrency proof**; completion items 308–310 remain subject to database/runtime validation.
- Recorded evidence, known unchanged test/type-check failures and remaining acceptance in `tasks/Trading_Engine_V2_Lifecycle_Results.md`. No activation, deployment, real DB writes, threshold tuning or commits.

### Second increment — ATR/precision and controlled R:R research

- Shared score features now convert ATR CAD to percentage points once, use the matching trigger close, exclude later bars, and retain invalid/missing ATR as null/ineligible. The 0.35% floor and RVOL denominator remain unchanged. Scorer syntax/determinism/immutability fixtures were repaired.
- Research replay uses conservative decimal stop/target construction, retains numerical trigger/next-open evidence, and rejects inconsistent target/minimum configurations before data fetch. Eight-decimal research precision is not production tick-size compliance.
- Strategy §18 establishes Fixed 2R baseline. Added unactivated named v39 2R and 2.25R research drafts; historical/active profiles are unchanged. Both variants were evaluated on identical freshly fetched archived datasets across six October 7 symbol sessions (12 successful runs, zero trades).
- BTO.TO 13:10's measured ATR is 0.182265%, genuinely below the preserved 0.35% floor. Results and limitations are in `tasks/Trading_Engine_V2_Correctness_Results.md`; archives are in `tmp-v39-comparison-2026-10-07/`.
- This is partial WP3/WP4/WP5 progress, not completion: structural/participation placeholders, authoritative production plan/ticks, corporate-action data, routing/schema preservation and real sandbox lifecycle verification remain outstanding.

## Implementation progress — isolated PostgreSQL increment

- Added a guarded fresh PostgreSQL 16 cluster runner and real-Prisma lifecycle tests, with market/marker seams only. Five database-backed tests plus one pure URL guard passed; focused regression validation passed **222 tests across 10 suites**.
- Verified full lifecycle, duplicate-candidate concurrent entries, competing exit markers, real foreign-key/unique constraints, and trigger-induced rollback with idempotent risk compensation. Owned test clusters were stopped and removed; application databases were untouched.
- Repaired a real Prisma session-date validation error and bounded concurrent decision-upsert `P2002` retries. Detailed reproduction and limitations are in `tasks/Trading_Engine_V2_Postgres_Results.md`.
- At this increment, WP7 aggregate concurrency acceptance remained incomplete because distinct candidates did not re-evaluate portfolio caps under the reservation lock. Subsequent repairs are recorded below; migration-history parity, partial/concurrent fills and deployed natural-session observation remain unproven.
- No profile activation, deployment, threshold tuning or commits.

## Implementation progress — locked-capacity increment

- New reservations validate persisted pinned risk context and re-evaluate current cash, open risk, pending slots and exposure under the account lock. Fixed approved quantities reject excess capacity rather than resizing; all-session ACTIVE/CONSUMED reservations count.
- Expiry retains capacity behind executable/filled/ambiguous entries, and executable creation/release synchronize on the same account lock. New autonomous BUY orders no longer claim unfunded account cash; current quantity drives position valuation instead of stale cached market value.
- Repaired concurrent journal upsert races with one bounded Prisma `P2002` retry and aligned older PostgreSQL reservation fixtures with the mandatory context contract.
- Extended real PostgreSQL validation passed **31 tests across two suites**; focused regressions passed **664 tests across 27 suites**. Accounting tradeoffs and remaining evidence are in `tasks/Trading_Engine_V2_Capacity_Results.md`.
- The specific reservation cap race is repaired, but migration parity, real concurrent partial fills, historical repair and deployed natural-session evidence remain incomplete. No activation, deployment, threshold tuning, application DB writes or commits.

## Implementation progress — fresh migration-history parity

- Added `--migrations` to the isolated PostgreSQL runner: full migration deployment, status check, explicitly asserted no-op redeploy, fail-closed database/datamodel diff, then the two PostgreSQL suites. No schema-push fallback in this mode.
- All **35 historical migrations applied**, status was up to date, redeploy reported no pending migrations, Prisma diff exited **0**, and **31 tests passed** on the migrated schema. Historical migration SQL and schema were preserved unchanged.
- Recorded source hashes, upgrade warnings and evidence limits in `tasks/Trading_Engine_V2_Migration_Results.md`. Fresh-install parity is verified; populated existing-database upgrades remain unproven, including a historical migration that drops two tables.
- Next priority is real partial-fill/concurrent-reconciliation verification. No application DB writes, activation, deployment, threshold tuning or commits.

## 13. First work session

Start by obtaining the actual updated diff and experiment profile, determining which experiment produced `summary.jsonl`, and instrumenting numerical evidence for SCORE_INELIGIBLE, R:R and stop distance. Reproduce one candidate for each major failure using its frozen prefix. Repair the shared contracts and prove a fully eligible sandbox fixture can trade. Only then expand research or tune thresholds.

The remaining natural entry count is an outcome to measure. The implementation is successful when the engine can execute eligible trades correctly and explain all rejections, even on days with no qualifying opportunities.
