# Trading Engine V2 — WP1 baseline evidence

Evidence inspected on 2026-10-08. **Scoped WP1 start, not WP1 completion, deployment evidence, or permission to activate/tune.** Repository base: `43df0c793a9dafa92017b2903250af7efb93217b` (`feat/short-trade`). The supplied implementation plan was already untracked and is unchanged. This change adds import/activation identity checks and an identity-only draft; it does not repair routing, decision logic, risk, or thresholds.

## 1. Preserved incident inputs and provenance

Byte-level SHA-256 values (not normalized profile/dataset hashes):

| Input | SHA-256 |
|---|---|
| `tmp-baseline/summary.jsonl` | `d0db8e45d6726e27d6e233433acd7c218e48ab64bfe1a118a0dd9f01f414305b` |
| `docs/v2-no-trade-investigation-report.md` | `fb1a73fd4f774a5223ba5757c9614b18cd773fe5e6895446e218fb33e427f78c` |
| `apps/web/trading-profile/v37.json` | `1b711992216c083398353ad9ede7bc15c78dbd1cc314d07ae3c224119b5ad85b` |

All three inputs remain untouched. The report and summary were both added by `43df0c7`; that is their **retention commit**, not evidence of the code/configuration used when the runs executed. The summary has no experiment ID, parent, run ID, code commit, dirty-diff hash, profile snapshot/hash, provider payload hash, timestamp of execution, balance, policy IDs, or structured errors. Its stage (before/after any claimed fix) is unknown.

### Run inventory

The retained file has exactly the Cartesian product below, each pair occurring once:

| Toronto session | BB.TO | ATH.TO | MU.TO | WCP.TO | BTE.TO | BTO.TO |
|---|---|---|---|---|---|---|
| 2026-10-05 | row 1 | row 2 | row 3 | row 4 | row 5 | row 6 |
| 2026-10-06 | row 7 | row 8 | row 9 | row 10 | row 11 | row 12 |
| 2026-10-07 | row 13 | row 14 | row 15 | row 16 | row 17 | row 18 |
| 2026-10-08 | row 19 | row 20 | row 21 | row 22 | row 23 | row 24 |

Every retained row has `exit: 0`, `trades: 0`, and `Bars: 78 | Trades: 0 (0 closed) | Wins/losses: 0/0`.

- Recorded attempts: **24**; unique symbol/session pairs: **24**; duplicate pairs: **0**.
- Completed/successful processes: **24**; recorded failed processes: **0**.
- Reported bars: **1,872** across runs; this is not a count of unique market observations (benchmark bars can be shared).
- Trades, closed trades, wins and losses: **0**. Process success does not mean entry gates passed.
- Total attempts across *all* investigation stages: **unknown**. An output row establishes a recorded attempt, not an exhaustive launch log.

The report claims two failures (HIVE.TO on Oct 6 and AQN.TO on Oct 8) and 22 successful runs within a 24-run sample. Neither symbol occurs in the retained summary. It is unresolved whether these were separate attempts, replaced runs, a different experiment, or report errors. **Do not subtract two from these 24 successes or assert 26 total attempts.** Recover launch logs/raw errors before reconciling the larger investigation inventory.

### Recounted reasons

Parse each semicolon-delimited `reasons` entry at its last colon and sum its integer count; count run presence separately. These counts agree with the implementation plan's summary table:

| Reason | Occurrences | Runs containing reason |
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
| **Total overlapping occurrences** | **1,019** | — |

These are not unique candidates, first blockers, detected opportunities, or causal percentages. Some reasons overlap even within the same gate/candidate. There is no retained candidate timeline to reconstruct the funnel or prove that every `SCORE_INELIGIBLE` occurrence was specifically an ATR failure. The report's 22-run counts and zero post-alignment R:R rejections describe a different or unverified stage; they do not describe this summary. Its matrix values are not a reliable total-rejection count: e.g. BB Oct 5 has 24 overlapping reason occurrences, while the report labels that cell `13 rej`.

## 2. Git history versus report claims

Inspected available `git log --all` history and relevant diffs. Local/remote refs are not proof that these commits were deployed; unavailable branches, external patches or unretained work cannot be excluded.

| Reported change/evidence | Retained source/history evidence | Conclusion |
|---|---|---|
| Shared chart feature builder | Added in `2da9af365ebba0b6630f99dcd6d54c6387bd44bc` | Present, but still emits `atr / quote.price` as `atrPct`; structure flags and `closesBeyondRequiredLevel` remain `true`, participation remains `0.4`, missing spread uses `8` bps. |
| ATR percentage-point and real structure fixes plus feature tests | No corresponding fix in the inspected history; `v2-chart-features.test.ts` is absent | Claimed updated diff/test evidence unavailable. Do not label source post-fix. |
| Replay stop buffer and target alignment | Replay added in `2da9af3`; `43df0c7` changes profile/report/runbook/summary, not replay code | Current stop rounds `close - max(ATR, minStopBps * close / 10000)` to 8 decimals; target rounds `close + 2 * distance`. Claimed new stop buffer/alignment diff unavailable. |
| Momentum scorer comment/test fixes | Scorer/tests introduced in `51f9960becc33d632de11a02629e79a67fd10edc`; no subsequent test-file change in inspected history | Current type-check finds syntax errors at test lines 496/502. Report's claimed parse fix and assertion-failure diagnosis cannot be adopted as current verification. |
| Added V2 fields in historical v37 | Diff in `43df0c7` adds mandate exclusions, regime, supportive/neutral policy, bar-state-machine and risk/gap fields | Verified source change; existing risk limits and quality thresholds were not recalibrated by that diff. Not a DB activation record. |
| `v37-2r-experiment.json`, `v37-2r-score70-experiment.json`, ATR-floor override | Named in report; not retained in current tree/tracked-file inventory | Exact research profiles/override implementation unknown. |
| Repeated before/after zero-trade measurements | Only `tmp-baseline/summary.jsonl` retained; `tmp-cycle1.jsonl`, `tmp-probe.jsonl`, and `tmp-replay-batch.js` absent | Cannot verify equality of two experiments or assign this summary to either stage. |
| Replay tests pass 35/35 | Current replay suite has 32 tests; all 32 passed in this session | Current test evidence, not confirmation of report's missing three tests. |

`tasks/v2-chart-replay-runbook.md` claims percentage-point conversion while the retained builder still emits a fraction. Its production-parity warnings remain relevant. No report, completion document, JSON `ACTIVE` label, or git commit substitutes for a deployment/DB observation.

## 3. Actual call chains (source evidence only)

### Scheduled worker

1. `apps/web/worker/index.ts` loads worker environment and calls `runExecutionPlaneWorker(resolveExecutionPlaneWorkerConfig())`.
2. `worker/execution-plane.ts` reconciles account tasks and starts `worker/task-scheduler.ts` (configured 5-second polling, claim limit 10, stale lock 5 minutes). Those are code configuration values, not observed historical task cadence.
3. The scheduler claims tasks and invokes `runScheduledTaskHandler` in `lib/scheduler/task-registry.ts`.
4. `account.autonomous-paper-engine.tick` checks/defers for the XTSE session, optionally generates the post-close report, then calls `runWatchlistScannerTick({ userId, accountId, autonomousPaperEngine })`.
5. `worker/watchlist-scanner.ts` gets a profile-activity universe in autonomous mode (default limit 10, cached rankings and optional universe journal); non-autonomous mode uses the watchlist (default limit 50).
6. **The registry does not pass `useV2Strategy`.** The scanner's autonomous branch uses the dispatcher only when that option is truthy; otherwise it calls the v1 `runAutonomousChartSignalForSymbol` directly. The comment saying “use the dispatcher” is insufficient to prove the branch is taken. The legacy `startExecutionPlaneWorker` scanner call also omits the option.

Thus the scheduled path at the inspected commit does **not** establish a v2 worker execution, even if the global flag is enabled. Routing repair is deliberately outside this change.

### Dispatcher and interactive runner

`worker/runner-cli.ts:scanOneSymbol` can invoke `runAutonomousChartSignalDispatcher` when its `useV2` option is enabled; otherwise it invokes v1. The dispatcher calls `shouldUseV2Strategy`, which requires both the module-load `STRATEGY_V2_ENABLED` flag (`1` or case-insensitive `true`) and a resolved active snapshot with `schemaVersion: trading-profile.v2`.

When selected, the chain is:

`runAutonomousChartSignalDispatcher` → `runV2AutonomousChartSignalForSymbol` → active v2 profile/data/candidate loading → `decideV2Entry` → chart-quality checks → `executeAutonomousPaperEntryFromChartSignal`.

This is **not** a call to the standalone `runV2AutonomousChartSignal` service. That service is imported into integration but no invocation was found there (or elsewhere outside its declaration). The paper engine constructs its own plan; a replay passing `decideV2Entry` is not proof of a persisted entry/lifecycle.

Additional source blockers, not repaired here:

- `trading-profile-repository.ts:snapshotFromVersion` and `buildVersionConfig` force `TRADING_PROFILE_SCHEMA_VERSION` (v1) and resolve through the v1 contract. The profile PUT contract is also v1. Identity-only validation does not make these v2-preserving.
- Integration returns zero from missing open/prior-close loaders and an empty corporate-action event list; explicit missing-input semantics remain unresolved.
- Original HEAD's `recordRejectionWithV2` attributed rejections to `DEFAULT_TSX_INTRADAY.v2`. This increment now passes the resolved profile version; historical records are not rewritten.

### Shadow analysis

When `autonomousPaperEngine` is false, the scanner calls `runShadowAnalysisForSymbol({ userId, symbol })`, not the dispatcher or v2 standalone service. Scheduled tasks can reach that branch when their payload disables autonomy. The interactive shadow-analysis script is another entry point; neither route is evidence that the v2 paper-entry path ran.

**No sampled real job/log/DB row was supplied or queried.** Resolved runner/profile at the time of an actual worker job remains unproven. Needed evidence: job/task ID, execution timestamp, payload/options, effective flags, selected branch, resolved profile snapshot/version/schema, and linked plan/order/journal records. The existing dispatcher debug fields include schema and selected version but not the profile version ID.

## 4. v37 mismatch and safe successor

Historical `apps/web/trading-profile/v37.json` contains:

- snapshot ID `v37-local-3pos-2pct`, schema `trading-profile.v2`;
- snapshot name ending in **v36**;
- envelope ID `v36-local-3pos-2pct`, number **36**, status `ACTIVE`, and Oct 2 activation metadata.

Those are file contents only. The embedded profile/account IDs and `SANDBOX` label have not been checked against any DB. The file does not prove the active account configuration.

The report also describes risk/mandate values different from the historical snapshot: report price range 3–30 versus file 1–50, risk/trade 0.25% versus 2%, max positions 2 versus 3, open risk 1% versus 6%, gross exposure 75% versus 95%, symbol exposure 25% versus 33%. It might describe defaults or a missing research variant; that provenance is unknown. Both specify an absolute CAD 15 limit. Do not infer an effective risk change from labels alone.

Added `apps/web/trading-profile/v38-identity-draft.json` as an **identity-only successor**, not an activated/exported DB version:

- snapshot and envelope ID both `v38-local-3pos-2pct`, number 38, name explicitly v38/identity-only draft;
- status `DRAFT`, `activatedAt: null`, `archivedAt: null`; `createdAt` omitted because no DB creation occurred;
- original profile/account references preserved as inherited metadata, not validated runtime facts;
- every snapshot field other than name/version ID remains equal to v37, including risk, thresholds, session, 2.25 minimum R:R and schema.

Successor file SHA-256: `e18df6e6f34185d681e7b1944305fdc7c3c9c894f53054eb6a9deed6f02c4d75`.

Tests establish acceptance by the existing v2 schema and strict v2 replay loader. This is not approval for activation or a 2R-aligned strategy variant. The strategy document (§18) explicitly says baseline paper/production uses Fixed 2R; the retained profile still requires 2.25R and the replay constructs 2R. That conflict is documented, **not changed**.

### Minimal boundary validation

`trading-profile-identity.ts` uses non-empty string IDs consistent with existing contracts; it does not interpret human names, embedded version numbers, UUID formats, or status labels as authority.

- Export envelopes with `version` metadata must contain a non-empty `version.id` matching `profile.profileVersionId` before unwrapping/default resolution. Contradictory/malformed identities fail; historical evidence is never auto-corrected.
- Bare snapshots and `{ profile }` imports without version metadata retain existing schema/default behavior.
- Applied at day-replay import (also used by `apply-profile-recalibration.ts`), backtest import, strict v2 replay import, and profile PUT. In the v2 replay file, only the import boundary was changed; decision/fill logic is untouched.
- Activation checks stored config's `profileId` and `profileVersionId` against the owning row/version **before any transaction/writes**. It does not normalize contradictory IDs into a seemingly valid response.
- Profile API identity errors return 422; unrelated repository errors are not disguised as validation failures. Authorization/account scoping and rate limiting are unchanged. A coherent imported `ACTIVE` envelope still only requests a draft through PUT.

Behavior impact: previously tolerated contradictory envelopes now fail; stored versions with missing/contradictory identity cannot be activated until a coherent draft is created/reviewed. Existing active reads and historical files are not rewritten. The checks are identity validation only, not full schema migration or a stale-edit concurrency guard. No import/recalibration/activation script was executed against a DB.

## 5. Reproduction classification and missing manifest

| Evidence layer | Classification | What is reproducible |
|---|---|---|
| Retained run inventory/reason totals | **Exact** | Local JSONL arithmetic and hashes, independent of market data. |
| Source contracts and current unit fixtures | **Partial baseline reproduction** | Current code inspection and deterministic mocked/profile/replay tests. Not a re-execution of the incident data/configuration. |
| Original 24-run historical replay outcomes | **Unavailable for exact reproduction** | Raw symbol/benchmark intraday bars, prior daily bars, provider metadata, full timelines, and exact profile/code/override manifest are absent. |
| Report's before/after experiments and HIVE/AQN failures | **Unavailable** | Missing experiment profiles, patch/test output, second measurements and structured errors. |
| Historical deployment/worker/account lifecycle | **Unavailable** | No DB snapshot, deployed revision, environment snapshot or sampled job evidence. |

The retained historical CLI fetches Yahoo symbol/first-benchmark 5-minute bars and daily history with bounded periods and validates metadata. That is a capability of current source, not verified provider provenance for the incident file. A fresh historical fetch can be revised, incomplete or unavailable; it must be a **new experiment**, not relabeled exact reproduction. Do not substitute current live quotes for missing historical inputs. No market-data requests were made for this WP1 start.

Required manifest inputs before a comparison can be trusted:

| Input | Current evidence / missing action |
|---|---|
| Experiment/parent IDs; per-run ID and structured status/error | Absent. Preserve failures and replacements as distinct attempts. |
| Execution code commit and dirty-diff hash | Incident unknown; retention/base commits above are known. Capture actual execution revision/diff. |
| Full normalized profile/hash; strategy and risk-policy IDs; overrides | Incident unknown. Report names missing research files; v37/successor are not substitutes. |
| Dataset hash, provider/version/request timestamps/metadata | Absent. Archive point-in-time symbol and benchmark intraday/daily payloads, spread and corporate-action inputs. |
| Clock/timezone/session boundaries | Sessions are labeled Toronto in report; process clock/as-of/timezone snapshot unknown. |
| Universe and balance | Six-symbol retained matrix known; CAD 100,000 asserted only by report. Production point-in-time universe/rankings unknown. |
| Fill/slippage/commission assumptions | Current simulator is in-memory, single-position, next-open, fixed 2R (default 5 bps slippage); actual incident overrides unknown. No portfolio reservation parity. |
| Active account/profile/mode, worker schedule and effective flags | Unknown; export approved read-only runtime evidence. Do not treat file labels or code defaults as observed state. |
| Positions, pending orders, reservations, losses/drawdown/consecutive-loss locks and kill switches | Unknown; need same-time account state, not today's state. |
| Production orders/plans/rejected triggers/journals for Oct 5–8 | Not queried. Use actual Prisma contracts and known strategy attribution, including original HEAD's hardcoded rejection-profile limitation for historical records. |

Do not include secrets in any manifest/export. Profile hashes from this new draft must not be backfilled as if they were the incident profile hash.

## 6. Verification in this work session

- Reproduced import bug first: new identity suite initially failed its three loader regressions because each loader accepted historical v37. After wiring validation, the suite passes **14/14**.
- Full targeted suites pass: profile identity, profile repository, profile PUT API, activation API, day-replay CLI, and v2 day replay (**six suites, 90 tests**). Replay is **32/32**, not the report's 35/35.
- Backtest import-only tests: `pnpm --filter web exec vitest run lib/trading-engine/__tests__/backtest-cli.test.ts -t '^resolveProfile'` — **5 passed**, 22 other tests excluded by the filter.
- Wider targeted command including the whole backtest CLI suite: **116 passed, 1 failed** across seven suites. Failure: `runBacktestFromCli > runs a successful backtest end-to-end with mocked market data`, line 320 (`"outcome" in result` expected false, received true). The same test fails with the original `HEAD` backtest loader temporarily restored; edits were restored afterwards. Left unchanged as unrelated.
- `pnpm --filter web type-check` — blocked by three syntax diagnostics in untouched `lib/trading-engine/__tests__/momentum-score.test.ts`: TS1005 at 496 and TS1128 at 502. No claim of a clean build/type-check or the report's two runtime assertion failures.
- `git diff --check` passes. Incident input hashes remain equal to §1; successor settings equality is asserted in tests.

Passing six-suite command:

```sh
pnpm --filter web test \
  lib/trading-engine/__tests__/trading-profile-identity.test.ts \
  lib/trading-engine/__tests__/trading-profile-repository.test.ts \
  app/api/v1/engine/profile/__tests__/route.test.ts \
  app/api/v1/engine/profile/activate/__tests__/route.test.ts \
  lib/trading-engine/__tests__/day-replay-cli.test.ts \
  lib/trading-engine/__tests__/v2-chart-signal-day-replay.test.ts
```

No production build was run: this repository's `build` script generates Prisma, deploys migrations and seeds before Next build, outside this scope. No DB writes/queries, profile activation, risk/threshold changes, decision-module changes, deployment or commits were performed.

### Initial WP2 diagnostic wiring

`v2-runner-integration.ts` now records the resolved profile version on loss-lock and decision rejections, persists scorer input/component evidence and applicable profile score thresholds, and journals quality rejections with the evaluator's actual measurements/thresholds (including `planPrices` ATR, stop distances/multiples and R:R). Codes remain stable strings; explanation text is stored separately in the existing JSON evidence field. The conflicting scorer ATR input is retained as `scorerAtrInput`, not falsely labeled corrected percentage points.

Rejection write failures are reported operationally. A failed post-entry journal write logs the error but preserves `ENTRY_CREATED`; an order already created must not appear safe to retry. No downstream gate is newly evaluated and no diagnostic bracket is fabricated.

Combined validation passed **seven suites, 97 tests**, including all seven diagnostic tests. Seven diagnostic tests cover profile attribution, score evidence, quality evidence (including the real evaluator), loss-lock rejection, rejection journal failures, and post-entry journal failure isolation. These are audit-wiring tests, not proof of a real sandbox lifecycle. Full shared terminal decisions, snapshot/profile hashing, replay/journal parity and funnels remain subsequent WP2 work.

The existing `v2-runner-integration.test.ts` has five failures: v2 strategy selection, profile resolution, closed-market and two data paths. Review of original HEAD confirmed that repository snapshot normalization already forces v1, explaining these failures before this increment. They remain unfixed here.

## 7. Remaining WP1 blockers / handoff

1. Recover historical experiment manifests, raw datasets/timelines, launch/error logs, missing research profiles and claimed updated diffs/test logs. Reconcile HIVE/AQN without modifying this 24-row inventory.
2. Obtain approved read-only deployment/account/task/universe/state exports and one sampled job proving actual runner/profile selection. WP1 acceptance cannot be met by static call-chain inspection alone.
3. Assign separate ownership for the scheduled scanner's omitted v2 option and repository/API schema preservation; identity checks deliberately do not fix either blocker.
4. Resolve 2R versus 2.25R through explicitly named research variants and authoritative policy review, without activating this draft or relaxing risk/quality thresholds.
5. Repair the untouched momentum test parse errors and investigate the unrelated backtest failure under their own scope before broad validation. Keep current passing test evidence separate from incident/deployment evidence.

**WP1 status:** inventory/contradictions documented and identity boundary protection implemented; exact incident replay and sampled worker proof remain blocked. No claimed production outcome.
