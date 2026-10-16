# Implementation Plan: Ross Cameron-Style TSX Momentum v3

## Overview

Implement the revised v3 strategy for TSX common shares in the existing autonomous paper-trading engine. The strategy remains paper-only and is introduced as a separate, versioned profile so existing active profiles are not silently changed. The user's 2% instruction is treated as a hard maximum per-trade risk; v3's 1% is the full-size default, with starter and no-news sizing below that ceiling.

## Architecture decisions

- Keep `DEFAULT_TRADING_PROFILE` and existing active account profiles unchanged. Add a named v3 profile template and use the existing profile-version workflow to create a draft; activation is explicit.
- Enforce a platform-level maximum of 2% planned equity risk per trade in profile validation and risk evaluation. The strategy profile defaults to 1% full-size risk and 2% maximum open risk for its single position.
- Do not add external news or float vendors until the user chooses vendors and credentials/terms are approved. Missing or unhealthy provider data must not be classified as “no catalyst” or as a valid float.
- Keep execution sandbox-only. A CAD account is required for TSX risk evaluation; do not alter seeded or existing account balances/currency automatically.
- Preserve current stricter entry/exit protections until their strategy-specific replacements are implemented and tested.
- Keep the scheduler, market-data acquisition, pure strategy decisions, and order side effects separated. Validate provider data at the boundary and fail closed on stale/ambiguous inputs.

## Task list

### Phase 1 — Safe profile foundation

- [x] Task 1: Add the v3 TSX momentum profile template and hard 2% per-trade risk ceiling.
- [x] Task 2: Add an account-scoped draft/activation path for the v3 profile; verify CAD sandbox eligibility and never auto-activate. v3 remains blocked from activation until strategy gates are implemented.

### Checkpoint A — Versioned settings are safe

- [x] Existing default values remain unchanged; the separate template is not activated by this change.
- [x] The v3 template validates with 1% normal risk and cannot exceed 2% per-trade risk.
- [x] Focused profile and risk tests pass.

### Phase 2 — Data and candidate discovery

- [x] Task 3: Separate pre-market watchlist preparation from entry eligibility; cap and log the per-refresh provider-operation budget, preserve caching, coalesce duplicate ticks, and back off discovery after provider failures.
- [x] Task 4: Replace cross-session time-of-day RVOL with an intraday volume-surge ratio: each completed bar versus the median of the prior 12 completed bars in the same session, using the profile's 2m/5m interval. Missing/incomplete same-session history rejects entry.
- [x] Task 5: Define provider-neutral news and float contracts, evidence timestamps, disagreement rules, and unavailable-data behavior. Concrete vendor integration remains pending selection and approval.

### Checkpoint B — Candidate evidence is trustworthy

- [ ] No entry is possible before the regular session or with stale/erroring inputs.
- [x] 4.5x current-session volume surge uses only the prior 12 completed bars from the same session; no prior-session intraday history is required.
- [x] News-unavailable and float-unavailable are distinct from valid no-news / valid float states.

### Phase 3 — Strategy gates and risk state

- [x] Task 6: Implement explicit setup mapping, signal evidence enrichment, and pre-entry gates (front-side/HOD freshness, VWAP, failed breakout, chase, spread, freshness, structural-stop/ATR bounds). Unsupported Ross patterns remain unmapped and are documented.
- [x] Task 7: Implement main/test lanes, 25%-starter-to-full risk sizing, realized-P&L cushion state, 50% notional cap, and durable same-day stopped-symbol lockout. Daily state is session-scoped and persists realized P&L plus stop-out symbols.
- [x] Task 8: Separate symbol analysis from order side effects; collect and validate candidates for a scan cycle before ranking and executing one winner. Rank by lane, sufficiently sampled expectancy when supplied or fallback pattern priority, confirmed current-session volume surge, verified session gain when available, then stable tie-breaks. Guard winner reservation/execution with an account-scoped atomic max-position boundary across concurrent ticks. Current scans use fallback pattern ranking until Task 11 provides tagged expectancy records; absent session gain remains unavailable and is never inferred from quote `changePercent`.

### Checkpoint C — Decisions are explainable and bounded

- [x] Each accepted/rejected signal candidate persists its evidence, lane, pattern, ranking inputs/fallbacks, configured risk budget, cap-binding state (or explicit not-allocated status), and reason codes; risk decision records persist effective risk and symbol-cap binding audit.
- [x] Only one eligible winner is submitted per scan cycle; no path bypasses the 2% hard risk ceiling, configured max-position/entry limit, daily 3% halt, or kill switch. Account-row locking and PostgreSQL concurrent-reservation tests pass.
- [ ] Focused strategy, risk, and sequencing tests pass.

### Phase 4 — Execution and open-position safeguards

- [x] Task 9: Add bounded entry timeout/cancel behavior, partial-fill protection resizing, halt handling, and startup/periodic reconciliation interlocks for persisted paper-trade protective-stop coverage. On a protection mismatch, pause entries with an account kill switch and publish an alert. Live-account/broker reconciliation is out of scope. Use the profile's `risk.maxPositions` setting to bound concurrent entries/positions; do not add a separate per-minute order cap.
- [x] Task 10: Add 5-second paper position management, monotonic +1.5R profit lock, +1R spike exit rule, exit-type tags, and 13:50 Alberta flatten while preserving protected/idempotent OCO handling. Focused verification passed (170 tests); forced-flat tests ensure remaining shares keep the episode/protective stop open. Project type-check remains blocked by 19 unrelated existing errors.

### Checkpoint D — Paper trade lifecycle is protected

- [ ] Entry, partial fill, stop, target, profit lock, spike exit, flatten, rejection, and reconciliation mismatch paths are covered by tests.
- [ ] Broker-side protective orders remain valid through partial fills and worker restarts.
- [ ] No overnight position survives the XTSE session.

### Phase 5 — Learning loop and promotion

- [ ] Task 11: Extend replay/journal reports for blocked winners and losers, lane/pattern/time/regime tags, worst-case ambiguous bars, realistic slippage/spread, and exit-type studies.
- [ ] Task 12: Validate the draft through historical replay and shadow/paper forward evidence; require the stated sample and walk-forward gates before any profile promotion.

### Final checkpoint — Paper-only acceptance

- [ ] Focused tests, full web test suite, type-check, and build pass (or pre-existing failures are identified separately).
- [ ] Replay and shadow evidence meet explicit acceptance thresholds.
- [ ] The v3 profile remains a draft until a human explicitly activates it for a CAD sandbox account.
- [ ] Live execution is not enabled by this project.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Yahoo does not reliably meet 5-second quote freshness or the requested scan volume | High | Measure latency and rate limits first; bounded requests; fail closed; do not promise 2-second polling without a suitable feed. |
| Provider disagreement or stale news/float data misclassifies candidates | High | Timestamped evidence, explicit unavailable state, configured freshness limits, fail closed. |
| Profile defaults silently change current accounts | High | Separate profile template, draft creation, explicit account-scoped activation, immutable historical versions. |
| Planned 1% risk is exceeded by rounding, slippage, gaps, or halts | High | Whole-share sizing, 2% hard cap, effective-risk logging, stop/position limits, daily kill switch; document that stop loss is not guaranteed maximum loss. |
| Partial fills, worker restarts, or simultaneous signals cause unprotected or duplicate orders | High | Durable idempotency, paper-trade reconciliation of persisted protective-stop coverage, existing OCO primitives, profile `risk.maxPositions` enforced under the account lock, and failure-injection tests. Live broker reconciliation is out of scope. |
| Replay overfits noise or survivorship-biased data | High | Point-in-time universe, adverse same-bar assumptions, cost/slippage model, blocked losers, minimum samples, walk-forward holdout. |
| Additional data vendors create credential, cost, licensing, or privacy obligations | Medium | No vendor integration until vendor is selected and approved; credentials via environment/secrets only. |

## Open decisions

- Select the secondary float and news vendors, including licensing, cost, rate limits, timestamps, and credentials. Until then, provider-dependent lanes remain disabled/fail-closed.
- Confirm that the current account is a CAD sandbox account before profile activation; the seed currently creates a USD sandbox account while autonomous risk evaluation requires CAD.
- [x] Forced exit cutoff is 13:50 Alberta time (10 minutes before the XTSE close) for the v3 profile; legacy profiles retain their existing cutoff.
- Decide acceptable quote age based on measured Yahoo latency and whether a different licensed feed is needed for 5-second freshness.
- Pattern expectancy may affect ranking only after the strategy's existing minimum evidence threshold (at least 30 closed trades for that pattern) and must be computed from persisted, appropriately tagged outcomes. Until Task 11 provides that evidence, use the fallback pattern priority.
- Verify and document a true intraday session-gain field before using it as a ranking tie-breaker; do not treat quote `changePercent` as session gain without confirming its semantics.
- Define a market-regime classifier before adding regime-conditioned pattern expectancy. Meanwhile, keep the profile draft/inactive and paper-only; Task 8 is not complete until the scanner collects all eligible symbols before submitting an entry and an atomic account-level reservation protects the winner from concurrent scans.
