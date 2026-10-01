# Chart Signal Entry Improvement Plan

> Status: Tasks 1–2 and 4–6 are implemented, together with Task 3's ATR/bracket gates. Task 3's compute-once/proposal-binding items and later phases remain open. This document is based on a review of `apps/web/lib/trading-engine/chart-signal-entry.ts` and its production callers. The original focused baseline passed 28 tests.

## Implementation checkpoint — 2026-09-30

- Added shared pure `chart-market-snapshot.ts` validation and connected it to live/replay chart quality evaluation. Quote price/timestamp, intraday/daily OHLCV, strict ordering, duplicate timestamps, completion, freshness, and quote/close divergence are checked. Bid/ask validation is now enforced by Task 4's spread classification.
- Quotes retain signed age; future skew is allowed only up to 5,000 ms. Bar freshness measures age from candle open, with an inclusive maximum of interval × `barStaleMultiplier`; completion requires at least one full interval.
- Live loading rejects malformed, duplicate, unordered, or materially future provider bars before completion filtering. The snapshot boundary does not reorder signal-bearing bars, preserving index identity. Replay retains its existing session normalization and validates each visible completed prefix.
- Task 2 selector behavior is implemented: empty latest-bar input returns `NO_COMPLETED_BAR`, time and index must both identify the supplied bar, historical opt-out prefers the newest actionable signal, and skipped/out representatives are deterministic.
- Replay quality, synthetic quote timestamps, risk/planning timestamps, and entry timestamps now use candle close; candle-open timestamps remain bar/signal identity. Replay metadata reports the resolved profile interval.
- Freshness/divergence measurements are included in persisted quote/bars score factors as well as the returned quality decision.
- Known follow-up: execution scorecard/quality upserts currently preserve existing records with `update: {}`. An accepted retry for a previously rejected signal/bar can retain the earlier decision evidence/outcome. Resolve this with durable attempt identity and proposal/audit persistence (Tasks 9–11 and 17), before declaring audit invariants complete.
- Validation: 127/127 tests pass across snapshot, selection, entry quality, runner, replay, and paper-engine suites. Full suite: 1,204 passed, 11 failed, 7 skipped. Failures are in unchanged news crawler/sector classification, AI credential validation, market screener defaults, and risk daily-loss assertions. Type-check is blocked by the missing `technologyServices` key in `lib/news/classify/sectors.ts`. `git diff --check` passes.
- Task 3 gate hardening is implemented: autonomous entries require at least 15 completed bars and finite, positive ATR; zero/missing/invalid ATR fails closed. A shared helper preserves the existing simple average of the latest 14 true ranges (not Wilder smoothing) across quality, live derivation, replay, and execution.
- Bracket geometry, minimum stop/reward cents, minimum reward/risk, unavailable ATR, lower/upper ATR bounds, and late VWAP distance now have distinct typed reasons. ATR limits are inclusive with an absolute `1e-9` comparison tolerance. The existing `STOP_DISTANCE_OUTSIDE_ATR_RANGE` umbrella reason is retained alongside directional ATR reasons. Stops above the maximum are rejected, not silently narrowed.
- ATR, risk/reward distances, stop ATR multiple, reward/risk, policy thresholds, and tolerance are persisted in `planPrices` factor evidence.
- Task 3 follow-up: ATR is calculated once per helper invocation, but derivation/quality/execution still invoke it separately. Computing it once across the pipeline and binding identical bracket values remain unchecked until Tasks 10–11 deliver the immutable proposal.
- Latest validation after Task 3: the seven focused suites (173 tests) pass within the full run. Full suite: 1,250 passed, the same 11 unrelated failures, 7 skipped. Type-check remains blocked only by the existing missing `technologyServices` key. `git diff --check` passes.
- Task 4 is complete: spreads are classified as `VALID`, `MISSING`, or `INVALID`. Both null/undefined sides are missing; partial, non-finite, zero, negative, or crossed sides are invalid and always rejected. Missing spread passes only with explicit `SANDBOX`/`PAPER` context and profile allowance. Unspecified or `LIVE` context fails closed on missing spread.
- Live sandbox eligibility is confirmed by an account-mode query scoped to account ID and user ID. Replay explicitly supplies `PAPER` context; it still respects the profile allowance. Exit-only and sequence-suppressed paths do not perform this lookup.
- Spread rejection codes are `SPREAD_UNAVAILABLE`, `SPREAD_INVALID`, and `SPREAD_TOO_WIDE`. Factor evidence records raw bid/ask, status, midpoint, measured/max spread, context, allowance, and inclusive `1e-9` comparison tolerance. Non-finite raw values are preserved as strings through JSON persistence.
- Task 4 validation: 131/131 focused tests pass across quality, runner, replay, and paper-engine suites. The full run before the final JSON round-trip test passed 1,279 tests with the same 11 unrelated failures and 7 skipped tests. Type-check remains blocked only by the missing `technologyServices` key. `git diff --check` passes.
- Task 5 is complete: shared `chart-daily-liquidity.ts` requires the configured number of distinct, valid, strictly ordered prior Toronto daily dates before computing liquidity. Missing, insufficient, duplicate-date, malformed, or unordered history fails closed. Current-session and future daily bars cannot contribute; malformed raw rows are rejected even outside the selected window.
- Both average shares and median daily `close × volume` are enforced using the latest `profile.mandate.requiredDailyBars` completed history window. Factor evidence records supplied/completed/required/window counts, ADV, median dollar volume, and thresholds. Chart execution revalidates liquidity and passes validated ADV into risk sizing; chart replay does the same without quote-volume fallback. Legacy rules-analysis sizing remains unchanged.
- Task 6 is complete: quality uses canonical `isXtseEntryWindowOpen`, requires an open XTSE session, and applies the exclusive stricter configured/session-safe cutoff. Early close, holidays, weekends, and DST are preserved. Late VWAP timing uses the calendar's cached Toronto formatter rather than constructing a local formatter.
- Tasks 5–6 validation: 224/224 focused tests pass across daily liquidity, entry sessions, quality, runner, replay, paper-engine, and XTSE calendar suites. Full suite: 1,365 passed, the same 11 unrelated failures, 7 skipped. Type-check remains blocked only by the missing `technologyServices` key. Independent review findings were addressed; `git diff --check` passes.
- Next increment: Task 7 marker-policy consolidation. Task 3's proposal-binding follow-up, Tasks 7–19, and the overall definition of done remain open.

## Context

The direct chart-signal path intentionally bypasses rules/shadow analysis and performs its own signal selection, sequence classification, quality gating, risk sizing, and allocation preview. The current implementation has a good deterministic and fail-closed foundation, but several protections are incomplete or only represented in tests rather than enforced end to end.

The highest-risk gaps are:

1. A stale latest bar can be treated as current because only bar count is checked.
2. Stop/ATR validation ignores the configured maximum and passes when ATR is unavailable.
3. Active reservations are not fully included in production cash, gross-exposure, position-count, symbol, and sector limits.
4. The final risk invariant is not recomputed atomically when a reservation is created.
5. Duplicate/cooldown/last-exit sequence states are declared but not fully populated in production.

## Goals

- Fail closed on stale, malformed, contradictory, or insufficient market data.
- Ensure the selected signal belongs to the exact latest validated completed bar.
- Apply the configured stop/ATR policy consistently, including unavailable ATR and both range bounds.
- Validate the same immutable entry proposal that risk evaluation, persistence, and execution consume.
- Enforce account-level risk and buying-power limits atomically across simultaneous or concurrent signals.
- Make duplicate, cooldown, exit-indicated, and pending-entry sequence behavior durable and auditable.
- Make chart quality scores meaningful, or remove score semantics that imply differentiation where none exists.
- Reduce duplicated ATR, price derivation, session, and allocation logic.
- Expand regression coverage for the uncovered edge cases.

## Non-goals

- Adding live brokerage execution.
- Enabling pyramiding or scale-in behavior.
- Adding short entries.
- Reintroducing `RulesBasedDecisionEvidence` as a dependency of the direct chart-signal path.
- Redesigning every detector formula in `trade-candidate-markers.ts`.
- Changing autonomous exit-management policy except where entry suppression depends on an exit signal.

## Required safety invariants

Before this work is considered complete, the following must always be true:

1. **Fresh snapshot:** an autonomous entry cannot proceed from stale or invalid quote/bar data.
2. **Exact signal bar:** the selected signal time and index identify the latest validated completed entry-interval bar.
3. **Bound proposal:** quality approval applies to the exact entry, stop, target, quote, profile version, and bar later used by risk and execution.
4. **Explicit volatility policy:** ATR unavailability never silently disables a configured stop-distance rule.
5. **Atomic account limits:** filled positions plus active reservations cannot jointly exceed cash, open-risk, gross, symbol, sector, or position-count limits.
6. **Idempotent sequence:** the same signal cannot create repeated entry attempts unless an explicit retry policy allows it.
7. **Stable audit codes:** persisted reason codes are typed identifiers, not human prose.
8. **Deterministic replay:** identical validated inputs and profile versions produce identical selection, quality, sizing, and sequence decisions.

## Priority summary

| Priority | Work | Reason |
|---|---|---|
| P0 | Market-data validation and bar freshness | Prevent entries from stale or malformed provider data |
| P0 | Complete ATR and bracket enforcement | Prevent stops outside configured volatility limits |
| P0 | Atomic allocation and reservation enforcement | Prevent aggregate account-limit violations |
| P1 | Durable sequence/idempotency state | Prevent repeated attempts and make exit/cooldown state real |
| P1 | Single immutable entry proposal | Prevent quality/execution drift |
| P1 | Spread and liquidity semantics | Distinguish missing sandbox data from invalid data |
| P1 | Completed-candle volume confirmation | Use reliable relative and sustained participation evidence without lookahead |
| P1 | Meaningful quality scoring | Make ranking and persisted score useful |
| P2 | Marker-policy consolidation | Remove accidental policy interactions |
| P2 | Module decomposition and shared helpers | Reduce drift and simplify future changes |
| P2 | Expanded observability and runbook updates | Make production behavior explainable |

## Phase 1 — Market-data and quality hardening

### Task 1: Add a validated chart market snapshot

- [x] Introduce a pure validation boundary for quote, entry-interval bars, daily bars, interval, and decision time.
- [x] Keep it independent from `RulesBasedDecisionEvidence`; reuse or extract generic validation primitives where appropriate.
- [x] Validate all quote values used by the pipeline as finite and semantically valid. (Price/timestamp at the snapshot boundary; bid/ask via Task 4's spread classification.)
- [x] Parse `quote.updatedAt` once and reject an invalid timestamp.
- [x] Stop clamping every future quote timestamp to age zero.
- [x] Either capture the decision time after market-data loading or allow only a small, explicitly documented future-clock tolerance.
- [x] Reject quote timestamps beyond the allowed future tolerance.
- [x] Validate bar OHLCV fields:
  - [x] `time`, `open`, `high`, `low`, `close`, and `volume` are finite.
  - [x] Prices are positive.
  - [x] Volume is non-negative.
  - [x] High is not below open, close, or low.
  - [x] Low is not above open, close, or high.
- [x] Require bars to be strictly ordered after normalization; reject duplicate timestamps rather than silently treating one as canonical.
- [x] Confirm the latest bar is completed at `asOf` for the configured entry interval.
- [x] Confirm the latest completed bar is fresh using the entry interval and `profile.dataQuality.barStaleMultiplier`.
- [x] Reject a latest bar timestamp materially in the future.
- [x] Check quote-to-latest-close divergence against `profile.dataQuality.maxQuoteLatestCloseDivergencePct`.
- [x] Return typed data-quality reasons, including separate reasons for invalid quote, stale quote, invalid bars, stale bars, and quote/bar contradiction.
- [x] Include measured quote age, bar age, maximum allowed age, latest close, quote price, and divergence in auditable evidence.

**Acceptance criteria**

- [x] A fresh quote cannot compensate for bars whose latest completed value is stale.
- [x] An old signal on the newest supplied-but-stale bar cannot enter.
- [x] Malformed, duplicate, unordered, or future-dated bars fail closed.
- [x] Small expected fetch-time clock skew is handled without accepting arbitrarily future-dated quotes.
- [x] Live runner and day replay use the same validation primitives with explicit replay-time behavior.

**Regression tests**

- [x] Fresh quote plus stale bars is rejected.
- [x] Future quote inside the allowed tolerance passes.
- [x] Future quote beyond the tolerance is rejected.
- [x] Invalid OHLC geometry is rejected.
- [x] Duplicate and unordered bar timestamps are rejected or normalized according to one documented policy.
- [x] Quote/latest-close divergence at, below, and above the threshold is covered.
- [x] Latest bar exactly at the freshness boundary is covered.

### Task 2: Make signal-to-bar matching exact

- [x] If `requireLatestBar` is true and there are no completed bars, return a typed skip result such as `NO_COMPLETED_BAR`; never fall back to all signals.
- [x] Require the selected signal to identify the latest validated bar coherently.
- [x] Replace permissive `time matches OR barIndex matches` behavior with a canonical match that verifies both fields when both are present.
- [x] Reject or skip signals whose time and index disagree.
- [x] Define and test behavior when `requireLatestBar` is false.
- [x] If historical selection is supported, prefer a clearly documented ordering that does not unexpectedly choose an old strong signal over a newer actionable signal.
- [x] Select the representative skipped/out signal deterministically rather than relying on input order.
- [x] Document that the selector receives completed, validated bars rather than implying it determines candle completion itself.
- [x] Rename helpers such as `latestCompletedBarIndex` if they only find the latest supplied bar and do not establish completion.

**Acceptance criteria**

- [x] Empty bars can never produce `SELECTED` when latest-bar enforcement is enabled.
- [x] Inconsistent signal time/index metadata cannot pass freshness checks.
- [x] Unsorted input cannot change which logical signal is selected after normalization.
- [x] All skipped results remain deterministic across input permutations.

### Task 3: Complete ATR and entry/stop/target enforcement

- [ ] Compute ATR once from the validated, ordered bar set. (Shared formula and validation complete; single computation across the pipeline awaits Tasks 10–11.)
- [x] Define an explicit autonomous-entry policy for unavailable ATR.
- [x] Default to fail closed when ATR is required but unavailable, unless a separately configured and tested fallback volatility source is approved.
- [x] Do not use `stopAtrMultiple === null` as an automatic pass.
- [x] Align the production minimum bar requirement with the chosen ATR policy.
- [x] Remove the current mismatch where production can accept three bars while ATR requires fifteen.
- [x] Enforce both configured bounds:
  - [x] `stopAtrMultiple >= profile.quality.minStopAtrMultiple`
  - [x] `stopAtrMultiple <= profile.quality.maxStopAtrMultiple`
- [x] Keep floating-point boundary tolerance explicit and consistent.
- [x] Separate structural bracket validity from policy validity:
  - [x] Invalid entry/stop/target geometry.
  - [x] Minimum stop cents.
  - [x] Minimum reward cents.
  - [x] Minimum reward/risk.
  - [x] ATR unavailable.
  - [x] Stop below minimum ATR.
  - [x] Stop above maximum ATR.
  - [x] Late VWAP reclaim distance.
- [x] Avoid returning `INVALID_ENTRY_STOP_TARGET` for an otherwise valid bracket that only violates an ATR policy.
- [x] Include ATR, risk distance, reward distance, stop ATR multiple, and reward/risk in factor evidence.

**Acceptance criteria**

- [x] A stop below the minimum ATR multiple is rejected.
- [x] A stop above the maximum ATR multiple is rejected.
- [x] Missing ATR follows one documented, tested policy and never silently disables the guard.
- [x] Exact minimum and maximum boundaries behave consistently.
- [ ] The same ATR and bracket values are used by quality, risk, persistence, and execution. (Immutable proposal binding remains Tasks 10–11.)

**Regression tests**

- [x] ATR unavailable.
- [x] Stop just below, exactly at, and just above the minimum.
- [x] Stop just below, exactly at, and just above the maximum.
- [x] Structurally invalid bracket with valid ATR.
- [x] Structurally valid bracket with invalid ATR distance.
- [x] Late VWAP reclaim with price-, ATR-, and reward-scaled thresholds.

### Task 4: Distinguish valid, missing, and invalid spreads

- [x] Replace `number | null` spread parsing with a discriminated result such as `VALID`, `MISSING`, or `INVALID`.
- [x] Treat both bid and ask absent as `MISSING`.
- [x] Treat only one side absent as `INVALID`.
- [x] Treat non-finite, zero, negative, or crossed values as `INVALID`.
- [x] Permit only `MISSING` spread when the caller explicitly confirms a sandbox/paper context and the profile allows it.
- [x] Do not infer sandbox eligibility solely from `allowMissingSpreadInSandbox`.
- [x] Always reject `INVALID` spread data.
- [x] Add separate reason codes for unavailable versus malformed/wide spreads where operationally useful.
- [x] Include bid, ask, midpoint, measured spread, maximum spread, and sandbox allowance in factor evidence.

**Acceptance criteria**

- [x] A crossed spread cannot pass as an allowed missing spread.
- [x] A partially missing spread cannot pass.
- [x] Missing bid and ask pass only in an explicitly eligible sandbox context.
- [x] Valid spreads pass or fail solely against the configured maximum.

### Task 5: Make daily liquidity requirements explicit

- [x] Stop treating `dailyBars === undefined` as an automatic liquidity pass for autonomous entry.
- [x] Require daily history when ADV is part of the quality contract.
- [x] Use `profile.mandate.requiredDailyBars` rather than a hard-coded 20-bar count.
- [x] Require at least the configured number of valid daily bars before calculating liquidity.
- [x] Validate and order daily bars before computing ADV.
- [x] Compute ADV from the latest configured history window.
- [x] Decide explicitly whether the direct path must also enforce `minMedianDollarVolumeCad`; document and test the decision.
- [x] If the direct path intentionally omits other mandate rules, make those omissions explicit rather than silently inheriting partial semantics.
- [x] Include history count, required count, ADV, and threshold in quality evidence.

**Implemented policy**

- Enforce both `minAdv20Shares` and `minMedianDollarVolumeCad`; the latter is the median of daily `close × volume`, not average dollar volume. History is mandatory even when either threshold is zero.
- `requiredDailyBars` counts distinct prior Toronto daily dates. Reject duplicate timestamps/dates, unordered history, invalid OHLCV, and unrepresentable timestamps rather than silently sorting or dropping malformed rows. Exclude current/future dates before selecting the latest configured window. The daily timestamp contract identifies the trading date in Toronto.
- Live/replay quality and chart risk sizing use the same helper and window. Chart entry does not substitute quote volume when daily liquidity is unavailable. The shared executor's legacy rules-analysis latest-20/fallback behavior remains unchanged.
- The direct quality path intentionally does not invoke the full rules-based mandate evaluator. It enforces bracket geometry, entry price, configured intraday data quality, and these daily liquidity thresholds, but does not add the rules evaluator's XTSE-versus-TSXV classification, common-share instrument classification, or quote-currency eligibility checks in this task. The existing CAD-account execution guard is separate and is not a substitute for quote-currency validation. No broader mandate expansion is claimed.

**Acceptance criteria**

- [x] Missing or insufficient daily history fails closed when liquidity is required.
- [x] One unusually high-volume daily bar cannot satisfy a multi-day ADV requirement.
- [x] The calculation follows the active profile's configured history count.
- [x] Replay and live evaluation apply the same liquidity formula.

### Task 6: Reuse the canonical XTSE entry-window policy

- [x] Replace the local Toronto minute formatter and inclusive cutoff logic with the canonical XTSE session/window helper.
- [x] Require the XTSE session to be open.
- [x] Use the stricter of the configured entry end and the session's safe/forced-exit cutoff.
- [x] Treat the end boundary as exclusive so entries at or after the cutoff are rejected.
- [x] Preserve early-close handling.
- [x] Preserve holiday and weekend fail-closed behavior.
- [x] Avoid constructing a new `Intl.DateTimeFormat` for multiple checks in the same quality decision.

**Acceptance criteria**

- [x] Exact entry-end time is rejected.
- [x] Exact forced-exit time is rejected.
- [x] Early-close sessions use the correct shortened window.
- [x] Pre-open, after-close, weekend, and holiday times fail closed.
- [x] DST transition dates use the correct Toronto-local session time.

## Phase 2 — Signal policy and sequence correctness

### Task 7: Consolidate entry-marker policy

- [ ] Introduce a typed entry-marker policy map containing:
  - [ ] Priority.
  - [ ] Minimum strength.
  - [ ] Minimum confidence.
  - [ ] Whether standalone entry is allowed.
  - [ ] Setup mapping.
  - [ ] Optional marker-specific quality rules.
- [ ] Define an `EntryMarkerId` type that excludes exit-only markers.
- [ ] Narrow selected signals to `direction: "in"` at the type boundary.
- [ ] Prevent `candle_pattern_exit` or another exit-only marker from being enabled as an entry by configuration.
- [ ] Make `volume_expansion` confirmatory by default, or require an explicitly approved strong/standalone policy.
- [ ] Do not rely on its current low confidence accidentally preventing entry.
- [ ] Rename `UNMAPPED_SIGNAL` or split it into clearer unsupported/disabled reasons.
- [ ] Keep deterministic strength, confidence, marker-priority, recency, and ID tie-breaking.

**Acceptance criteria**

- [ ] Each supported entry marker has one authoritative policy definition.
- [ ] Changing a global confidence threshold cannot accidentally convert a confirmatory marker into a standalone entry.
- [ ] Exit-only markers are impossible to select as entries through normal typed APIs.
- [ ] Setup mapping cannot drift between selection and execution.

### Task 8: Strengthen completed-candle volume confirmation

The detector already evaluates each completed candle's volume against preceding candle volume. Preserve that behavior, but make the baseline, time-of-day semantics, and multi-candle confirmation explicit enough for autonomous entry.

- [ ] Continue using completed candles only; never use the still-forming candle's partial volume for autonomous entry.
- [ ] Define one canonical completed-candle expansion metric:

  ```text
  completedBarVolumeRatio = latestCompletedBar.volume / priorCompletedBarVolumeBaseline
  ```

- [ ] Exclude the evaluated candle from its own baseline.
- [ ] Require a complete configured baseline before treating volume as confirmed; do not calculate an entry-grade expansion ratio from only one or two early-session candles.
- [ ] Keep lookback length and minimum expansion ratio in an authoritative profile/marker policy rather than scattering defaults.
- [ ] Define interval-specific behavior so a threshold calibrated for 2-minute candles is not silently applied to 5-minute candles without validation.
- [ ] Add a time-of-day-adjusted relative-volume measure because opening candles naturally have more volume than midday candles.
- [ ] Choose and document one no-lookahead baseline, such as:
  - [ ] The same interval slot across prior sessions; or
  - [ ] A validated expected intraday volume curve for the symbol.
- [ ] If the selected time-of-day baseline requires prior intraday sessions, fetch/cache the required history explicitly and bound its data and performance cost.
- [ ] Keep daily ADV as a separate liquidity/executability gate; do not treat it as latest-candle participation confirmation.
- [ ] Decide whether `profile.quality.minBarVolumeSma` is an autonomous entry gate, a graded factor, or not applicable; document and test the choice.
- [ ] Add multi-candle participation evidence rather than relying only on one spike:
  - [ ] Number of elevated-volume candles in the last `N` completed candles.
  - [ ] Whether completed-candle volume is increasing over a configured window.
  - [ ] Whether the latest expansion is sustained or immediately follows unusually low/zero-volume bars.
- [ ] Keep multi-candle conditions configurable by marker; do not require the same pattern for every setup.
- [ ] Require volume confirmation to accompany valid price structure, such as a breakout, reclaim, or range expansion.
- [ ] Keep standalone `volume_expansion` confirmatory by default rather than allowing raw volume alone to create an entry.
- [ ] Attach same-bar volume confirmation to the selected structural signal so deduplication cannot leave a low-information volume marker as the entry trigger.
- [ ] Include measured evidence:
  - [ ] Latest completed candle volume.
  - [ ] Baseline sample count and average/expected volume.
  - [ ] Raw rolling volume ratio.
  - [ ] Time-of-day-adjusted relative volume.
  - [ ] Elevated-volume count over the multi-candle window.
  - [ ] Volume trend/slope or increasing-volume flag.
  - [ ] Applied interval, lookback, and thresholds.
- [ ] Handle zero-volume, sparse, halted, and malformed bars explicitly rather than allowing division or fallback behavior to create misleading confirmation.
- [ ] Preserve replay determinism and prohibit any use of future candles or future-session volume in the baseline.

**Acceptance criteria**

- [ ] Every volume decision uses only candles completed at the decision time.
- [ ] An incomplete high-volume candle cannot strengthen or create an entry signal.
- [ ] Volume confirmation is unavailable, rather than guessed, when the required baseline is incomplete.
- [ ] Opening and midday candles are compared against an appropriate time-of-day expectation.
- [ ] A single isolated volume spike is distinguishable from sustained multi-candle participation.
- [ ] Volume alone does not trigger autonomous entry under the default marker policy.
- [ ] The same completed bars and profile produce identical live and replay volume evidence.
- [ ] Volume evidence is available to quality scoring, logs, persisted decisions, and UI diagnostics.

**Regression tests**

- [ ] Completed-candle ratio below, exactly at, and above the expansion threshold.
- [ ] Insufficient rolling baseline.
- [ ] First eligible candle after the full baseline becomes available.
- [ ] Opening candle versus opening-slot historical baseline.
- [ ] Midday candle versus midday-slot historical baseline.
- [ ] Increasing volume across several completed candles.
- [ ] One spike surrounded by weak volume.
- [ ] `N`-of-`M` elevated-volume confirmation.
- [ ] Zero-volume and sparse-volume baselines.
- [ ] Very high volume on an incomplete active candle is ignored.
- [ ] Structural signal with and without same-bar volume confirmation.
- [ ] Replay test proves no future-candle or future-session lookahead.

### Task 9: Implement durable sequence and duplicate state

- [ ] Define a stable signal identity using account, symbol, strategy version, marker ID, marker time, and any required profile/version context.
- [ ] Add `lastProcessedSignalKey` or equivalent state needed to return `IGNORE_DUPLICATE`.
- [ ] Populate `inCooldown` from durable records rather than only supporting manual injection in tests.
- [ ] Populate `latestExitSignalTime` from durable state or an explicitly persisted sequence record.
- [ ] Define how long an exit indication suppresses entry and what event clears it.
- [ ] Define retry behavior after quality, risk, planning, provider, or transient execution rejection.
- [ ] Prevent repeated attempts on every scanner pass for the same completed bar unless the retry policy explicitly allows them.
- [ ] Return `IGNORE_DUPLICATE` only when the duplicate identity is actually known.
- [ ] Otherwise remove the unused outcome until it is implemented.
- [ ] Reject or type-exclude `direction: "out"` inputs to the entry classifier.
- [ ] Keep blocker precedence explicit when exit, cooldown, pending order, and open position are simultaneously true.
- [ ] Split stable `reasonCode` from human-readable `message`.
- [ ] Persist typed sequence outcomes as reason codes rather than prose sentences.
- [ ] Ensure selected, ignored, retried, and cleared sequence events can be reconstructed from durable records or a dedicated sequence event stream.

**Acceptance criteria**

- [ ] The same signal cannot create repeated entry attempts during its protected/idempotency window.
- [ ] Active order/plan and open position/trade still block pyramiding.
- [ ] A valid exit indication suppresses entries until the documented reset event.
- [ ] A newer valid entry signal can restore eligibility when policy allows it.
- [ ] Cooldown behavior works in production without injecting test-only state.
- [ ] Persisted reason codes remain stable if human messages are edited.

**Regression tests**

- [ ] Exact duplicate signal.
- [ ] Same bar with a different marker.
- [ ] Same marker on a newer bar.
- [ ] Rejected signal retried within and after cooldown.
- [ ] Exit then older entry.
- [ ] Exit then newer entry.
- [ ] Pending order plus exit indication.
- [ ] Open position plus repeated strong entry.

## Phase 3 — One proposal from selection through execution

### Task 10: Introduce an immutable chart entry proposal

- [ ] Create a typed proposal produced after market-data validation and signal selection.
- [ ] Include at least:
  - [ ] Account and symbol identity.
  - [ ] Strategy and profile version IDs.
  - [ ] Selected signal and signal identity.
  - [ ] Validated latest completed bar.
  - [ ] Quote and decision timestamps.
  - [ ] Entry interval.
  - [ ] Entry, stop, and target prices.
  - [ ] ATR and stop ATR multiple.
  - [ ] Risk and reward distances and reward/risk.
  - [ ] Spread result.
  - [ ] ADV/liquidity measurements.
  - [ ] Completed-candle volume, baseline sample count, rolling expansion ratio, time-of-day relative volume, and multi-candle participation evidence.
  - [ ] Session/cutoff evidence.
- [ ] Derive entry, stop, and target once.
- [ ] Evaluate quality against that exact proposal.
- [ ] Pass the same approved proposal to risk sizing, persistence, planning, and execution.
- [ ] Prevent execution from independently re-deriving prices after quality approval.
- [ ] Prevent a caller from pairing a quality decision with a different proposal.
- [ ] Consider a stable proposal ID/hash if it materially improves persistence and idempotency.
- [ ] Keep planner overrides explicit and require quality to evaluate the overridden values before execution.

**Acceptance criteria**

- [ ] Quality-approved prices exactly match persisted and submitted plan prices.
- [ ] A planner override cannot bypass quality checks.
- [ ] ATR and evidence values cannot drift between runner and paper engine.
- [ ] Profile version changes create a new proposal/decision rather than mutating an approved one.

### Task 11: Remove duplicate derivation and evaluation

- [ ] Consolidate duplicate ATR implementations used by chart entry, runner, and autonomous paper engine.
- [ ] Consolidate duplicate chart-signal price derivation.
- [ ] Reuse canonical session utilities.
- [ ] Avoid calling `evaluateRiskDecision` twice against the same immutable snapshot merely to create a preview and then persist an identical decision.
- [ ] Build a preview from an existing decision when no state has changed.
- [ ] Keep preliminary UI preview distinct from the final atomic reservation-time decision.
- [ ] If state may have changed, label the earlier preview as provisional and expose any final quantity/reason change.

**Acceptance criteria**

- [ ] There is one authoritative ATR calculation for this path.
- [ ] There is one authoritative chart proposal derivation.
- [ ] A final decision is never represented as identical to a stale provisional preview without revalidation.
- [ ] Existing entry and replay behavior remains deterministic.

## Phase 4 — Atomic allocation and reservation safety

### Task 12: Enforce risk limits inside the reservation transaction

- [ ] Treat previews as advisory; enforce all account limits inside the transaction that creates the reservation.
- [ ] Lock the account before reading the final allocation state.
- [ ] Under the lock, load or calculate:
  - [ ] Current account cash/equity.
  - [ ] Filled-position gross exposure.
  - [ ] Filled-position symbol exposure.
  - [ ] Filled-position sector exposure.
  - [ ] Open position count.
  - [ ] Active reservation risk amount.
  - [ ] Active reservation cash amount.
  - [ ] Active reservation gross exposure.
  - [ ] Active reservation symbol exposure.
  - [ ] Active reservation sector exposure.
  - [ ] Pending entry/reservation count for maximum-position enforcement.
- [ ] Subtract active `cashAmount` from available buying power.
- [ ] Include active reservation buying power in gross exposure.
- [ ] Include active reservations for the same symbol in symbol exposure.
- [ ] Include active reservations in sector exposure when that limit is enabled.
- [ ] Count active entry reservations/orders against the maximum positions policy, or define and document an alternative pending-position cap.
- [ ] Re-run risk sizing using this final snapshot while the lock is held.
- [ ] Create the reservation only from that final approved decision.
- [ ] Keep idempotency checks inside the same transaction.
- [ ] Ensure concurrent scanner ticks and multiple workers cannot jointly over-allocate the same account.
- [ ] Preserve kill-switch validation inside the transaction.
- [ ] Return the final approved quantity, buying power, risk amount, binding constraints, and rejection reasons.

**Acceptance criteria**

- [ ] Filled positions plus active reservations cannot exceed any configured account limit.
- [ ] Four simultaneous candidates cannot bypass a three-position limit.
- [ ] Concurrent transactions cannot reserve the same remaining cash twice.
- [ ] Gross, symbol, and sector exposure account for both positions and active reservations.
- [ ] `riskReservation.cashAmount` exactly equals the final `buyingPowerRequired`.
- [ ] Idempotent duplicate requests return the existing reservation without incrementing aggregate state twice.

### Task 13: Correct and integrate sequential allocation previews

- [ ] Wire sequential preview behavior into the production orchestration where it improves operator visibility.
- [ ] Do not use the preview helper as a substitute for atomic final enforcement.
- [ ] Group cumulative preview state by account, or reject mixed-account request arrays.
- [ ] Require compatible account/profile snapshots within a batch.
- [ ] Increment projected pending/open position count after each approved preview.
- [ ] Track projected sector exposure.
- [ ] Continue tracking cash, gross exposure, open risk, and per-symbol exposure.
- [ ] Use `Decimal` or the repository's canonical money representation instead of JavaScript `number` for cumulative monetary values.
- [ ] Preserve typed `RiskRejectionReasonCode` values instead of widening to `string[]` where possible.
- [ ] Report binding caps when an order is approved at a reduced quantity, not only when it is rejected.
- [ ] Define deterministic priority using meaningful signal strength, confidence, marker policy, quality score, symbol, and bar time.
- [ ] Ensure unspecified priorities do not accidentally prevent documented score/symbol tie-breakers from running.
- [ ] Include provisional and final allocation values in the runner result when final reservation-time state changes the preview.

**Acceptance criteria**

- [ ] Two candidates that both fit receive deterministic allocations.
- [ ] An earlier allocation reduces later projected cash/risk/exposure.
- [ ] A near-maximum-position account does not preview multiple additional positions as independently available.
- [ ] Same-sector candidates respect cumulative sector limits.
- [ ] Mixed-account requests cannot contaminate one another's preview state.
- [ ] Preview rounding cannot create extra buying power.
- [ ] Operators can see which cap reduced an otherwise approved order.

**Regression and concurrency tests**

- [ ] Two sequential signals where both fit.
- [ ] First signal reduces the second quantity.
- [ ] First signal causes the second to be rejected for cash.
- [ ] First signal causes the second to be rejected for gross exposure.
- [ ] First signal causes the second to be rejected for maximum positions.
- [ ] Same-symbol cumulative exposure.
- [ ] Same-sector cumulative exposure.
- [ ] Mixed accounts.
- [ ] Two concurrent reservation attempts against the same remaining cash.
- [ ] Duplicate idempotency key under concurrency.
- [ ] Postgres integration coverage for account locking and final aggregate values.

## Phase 5 — Meaningful quality scoring and audit evidence

### Task 14: Choose and implement one quality-decision model

The current model is internally consistent but misleading: every failed binary factor produces a rejection reason, so every passing decision necessarily scores 100. Choose one of the following models and document the decision.

#### Preferred model: hard gates plus graded score

- [ ] Define non-negotiable hard gates separately from scored factors.
- [ ] Hard gates should include, at minimum, data validity/freshness, supported signal direction, exact signal bar, valid bracket, session cutoff, and mandatory risk prerequisites.
- [ ] Grade eligible factors such as signal confidence/strength, completed-candle volume participation, spread quality within the limit, liquidity margin, stop quality within the allowed range, and reward structure.
- [ ] Compare the total with `profile.quality.minScore`.
- [ ] Preserve hard-gate rejection even when the numeric score is high.
- [ ] Ensure two passing candidates can receive different scores.
- [ ] Use meaningful scores for deterministic allocation priority only after higher-order marker/sequence policy is applied.

#### Alternative model: hard gates only

- [ ] Remove the implication that score differentiates approved candidates.
- [ ] Stop using chart quality score as a priority input.
- [ ] Rank by explicit signal strength, confidence, marker priority, symbol, and bar time.
- [ ] Persist hard-gate evidence without a decorative weighted total.

**Evidence requirements for either model**

- [ ] Every factor records measured values and relevant thresholds.
- [ ] Passing factors remain explainable; their evidence must not be empty solely because they passed.
- [ ] Reason codes remain typed and stable.
- [ ] Human-readable messages can change without changing persisted identifiers.
- [ ] Score factor names use a stable union or contract when persisted or consumed by UI.

**Acceptance criteria**

- [ ] The meaning of `score` is documented and testable.
- [ ] `profile.quality.minScore` is either enforced or explicitly not applicable to this path.
- [ ] Approved candidates are not all assigned 100 unless hard-gates-only behavior explicitly removes ranking semantics.
- [ ] Replay and live decisions produce the same factors and score for the same proposal.

## Phase 6 — Module boundaries and maintainability

### Task 15: Split responsibilities into focused modules

Refactor only after behavior is protected by the new regression tests.

- [ ] Keep or create a small `chart-signal-entry.ts` facade if it provides a useful stable import surface.
- [ ] Move signal selection and marker policy into a focused module.
- [ ] Move sequence classification/state contracts into a focused module.
- [ ] Move market-data validation and quality evaluation into a focused module.
- [ ] Move proposal/price derivation into a focused module.
- [ ] Move allocation preview logic into a focused module.
- [ ] Reuse shared indicator/session/data-quality helpers instead of near-duplicates.
- [ ] Keep dependencies flowing from orchestration toward pure policy modules, not the reverse.
- [ ] Avoid coupling the direct path back to rules-analysis evidence types.
- [ ] Remove dead outcomes, helpers, and duplicate code only after callers and tests confirm they are unused.

**Suggested shape**

```text
chart-signal-policy.ts       marker policy and entry-only types
chart-signal-selection.ts    signal selection and deterministic ranking
chart-signal-sequence.ts     duplicate/cooldown/exit sequence decisions
chart-signal-proposal.ts     one-time entry/stop/target and metric derivation
chart-signal-quality.ts      hard gates, scoring, and audit evidence
chart-signal-allocation.ts   provisional preview and display contracts
chart-signal-entry.ts        optional facade/orchestration contract
```

**Acceptance criteria**

- [ ] No ATR or chart price derivation is duplicated across runner and paper engine.
- [ ] Session-window logic uses the canonical calendar implementation.
- [ ] Each module has one clear reason to change.
- [ ] Public contracts remain narrow and explicitly typed.
- [ ] Refactoring does not change behavior beyond the separately tested hardening work.

### Task 16: Tighten public types and reason contracts

- [ ] Replace broad `string` reason fields with typed reason-code unions where values cross persistence/UI boundaries.
- [ ] Keep a separate human-readable message field.
- [ ] Preserve `RiskRejectionReasonCode[]` in allocation previews.
- [ ] Narrow entry signals to an entry-only direction and marker type.
- [ ] Replace optional boolean sequence state where possible with an explicit normalized state object.
- [ ] Document timestamp units or use `Date`/ISO strings at module boundaries instead of ambiguous numbers.
- [ ] Avoid silent numeric fallbacks such as parsing an invalid decimal string as zero.
- [ ] Use canonical decimal handling for money and quantities.

**Acceptance criteria**

- [ ] Invalid state cannot be represented without an explicit escape hatch.
- [ ] Seconds-versus-milliseconds mistakes are prevented by types or conversion boundaries.
- [ ] Persistence receives stable codes, not display text.
- [ ] Invalid decimal input is rejected rather than silently converted to zero.

## Phase 7 — Observability, rollout, and documentation

### Task 17: Expand decision observability

- [ ] Log or persist the validated snapshot identity and proposal identity.
- [ ] Record quote age, bar age, interval, and freshness thresholds.
- [ ] Record ATR, stop multiple, reward/risk, spread, ADV, completed-candle volume, rolling and time-of-day-relative volume ratios, multi-candle participation evidence, and relevant thresholds.
- [ ] Record sequence outcome code and duplicate/cooldown identity.
- [ ] Record provisional allocation and final atomic allocation when they differ.
- [ ] Record binding quantity caps for approved-but-reduced allocations.
- [ ] Avoid logging secrets or unnecessary full account/profile objects.
- [ ] Ensure logs can correlate selection, quality, risk decision, reservation, plan, order, and trade episode.

**Acceptance criteria**

- [ ] An operator can explain why an entry was selected, rejected, reduced, retried, or suppressed without reproducing the run locally.
- [ ] A reservation-time quantity change is visible rather than silently differing from the preview.
- [ ] Sequence events can be reconstructed for one account/symbol/strategy.

### Task 18: Update operational documentation

- [ ] Update `tasks/autonomous-chart-signal-entry-runbook.md` after implementation.
- [ ] Document the validated-bar freshness rule.
- [ ] Document ATR-unavailable behavior and both stop/ATR bounds.
- [ ] Document missing versus invalid spread behavior.
- [ ] Document daily-history requirements.
- [ ] Document that only completed-candle volume is used for autonomous entry.
- [ ] Document the rolling baseline, time-of-day normalization, multi-candle confirmation, and insufficient-baseline behavior.
- [ ] Document duplicate and cooldown behavior.
- [ ] Document provisional versus final allocation semantics.
- [ ] Document reservation-time atomic enforcement and expected rejection codes.
- [ ] Document rollback through the existing autonomous-paper controls.

### Task 19: Stage the rollout

- [ ] Land regression tests before or with each behavior change.
- [ ] Keep changes in small slices: data validation, ATR, reservation safety, sequence state, proposal refactor, scoring, then module split.
- [ ] Do not combine the final module refactor with untested policy changes.
- [ ] Run paper-only forward observation before broader use.
- [ ] Monitor stale-data rejection frequency, duplicate suppression, allocation reductions, reservation conflicts, and entry counts.
- [ ] Confirm stricter validation does not create unexplained drops caused by provider timestamp semantics.
- [ ] Retain a rollback path that disables autonomous entries while preserving exits and protective management.

## Test matrix

| Area | Required cases |
|---|---|
| Quote freshness | stale, invalid timestamp, small future skew, excessive future timestamp |
| Bar quality | empty, malformed OHLC, negative volume, unordered, duplicate time, future, incomplete, stale |
| Signal matching | exact latest bar, stale bar, mismatched index/time, no bars, input permutations |
| ATR | unavailable, min boundary, max boundary, too tight, too wide |
| Bracket | invalid geometry, minimum cents, reward/risk, late VWAP reclaim |
| Spread | valid narrow, valid wide, both missing, one missing, zero, negative, non-finite, crossed |
| Liquidity | missing daily bars, insufficient history, exact required count, low ADV, sufficient ADV |
| Completed-candle volume | threshold boundaries, full baseline, opening/midday normalization, increasing volume, isolated spike, N-of-M confirmation, zero volume, incomplete candle ignored, no lookahead |
| Session | pre-open, open, exact entry cutoff, exact forced exit, early close, holiday, DST |
| Marker policy | each supported marker, exit-only marker, volume confirmation, disabled marker |
| Sequence | duplicate, cooldown, pending, open position, exit suppression, newer entry reset |
| Proposal binding | planner override, profile version change, execution receives exact approved prices |
| Allocation | cash, open risk, gross, symbol, sector, max positions, reduced quantity, mixed accounts |
| Concurrency | simultaneous reservations, duplicate idempotency key, kill switch activated during entry |
| Scoring | hard-gate failure, threshold boundary, differentiated passing scores, deterministic replay |

## Validation commands

Run the most focused tests first, then broaden:

```text
pnpm --filter web test lib/trading-engine/__tests__/chart-signal-entry.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-chart-signal-runner.test.ts
pnpm --filter web test lib/trading-engine/__tests__/autonomous-paper-engine.test.ts
pnpm --filter web test lib/trading-engine/__tests__/risk-reservations.test.ts
pnpm --filter web test lib/trading-engine/__tests__/xtse-calendar.test.ts
```

When a Postgres test database is available:

```text
pnpm --filter web test lib/trading-engine/__tests__/risk-reservations.postgres.test.ts
```

Before completion:

```text
pnpm --filter web type-check
pnpm --filter web test
```

Document unrelated pre-existing failures rather than weakening or skipping the new safety assertions.

## Recommended implementation order

1. Add failing regression tests for stale bars, malformed spread, missing ATR, excessive stop ATR, completed-candle volume, and allocation limits.
2. Add the validated market snapshot and exact signal/bar matching.
3. Complete ATR and bracket policy enforcement.
4. Correct spread, daily liquidity, and session semantics.
5. Implement the full-baseline, time-of-day-adjusted, completed-candle volume policy without lookahead.
6. Enforce risk atomically in the reservation transaction.
7. Correct and integrate sequential allocation previews.
8. Implement durable duplicate/cooldown/last-exit state.
9. Introduce the immutable chart entry proposal and remove duplicate derivation.
10. Choose and implement the quality-score model, including completed-candle participation evidence.
11. Consolidate marker policy and tighten public types.
12. Split modules without mixing in additional behavior changes.
13. Update observability, runbook, and paper-forward validation.

## Definition of done

- [x] Stale or invalid quote/bar data cannot create an autonomous entry.
- [x] The signal belongs to the exact latest validated completed bar.
- [x] ATR unavailability follows an explicit fail-closed or separately configured policy.
- [x] Both minimum and maximum stop ATR multiples are enforced.
- [x] Invalid spread data cannot pass as allowed missing sandbox data.
- [x] Required daily history and liquidity thresholds are enforced consistently.
- [ ] Autonomous volume confirmation uses completed candles only, requires its configured baseline, accounts for time of day, exposes sustained participation evidence, and contains no replay lookahead.
- [ ] Volume alone cannot trigger autonomous entry under the default marker policy.
- [x] Entry cutoff behavior uses the canonical XTSE session policy.
- [ ] Duplicate, cooldown, pending, open-position, and exit-indicated states work from production state.
- [ ] Quality approves the exact proposal later used by risk and execution.
- [ ] Risk is re-evaluated atomically against filled positions and active reservations.
- [ ] Cash, open risk, gross, symbol, sector, and maximum-position limits cannot be exceeded by concurrent signals.
- [ ] Preview and final allocation differences are visible and auditable.
- [ ] Quality score semantics are documented and meaningful.
- [ ] Persisted reasons use stable typed codes.
- [ ] Duplicate ATR, price derivation, and session implementations are removed.
- [ ] Focused unit and Postgres concurrency tests pass.
- [ ] Type-check and the full test suite pass, or unrelated pre-existing failures are documented.
- [ ] The runbook reflects the final policies and rollback procedure.
- [ ] Paper-forward behavior receives human approval before broader use.
