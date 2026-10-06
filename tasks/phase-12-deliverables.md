# Phase 12 — Paper-Trading Promotion Checklist

**Phase:** Phase 12 — Paper trading & promotion
**Status:** ✅ Documentation complete (operational phase, no new code)
**Files added:** 1 doc (`promotion-checklist-v2.md`)

This phase is operational: the team runs the v2 strategy in paper mode for 20+ sessions, monitors the v2 metrics, and decides whether to promote to live trading. There is **no new code** in Phase 12 — instead, this document codifies the criteria, daily review checklist, and escalation procedure.

---

## Companion document: `promotion-checklist-v2.md`

The full operational checklist is in `tasks/promotion-checklist-v2.md`. Summary:

### Promotion criteria (must all be met for 30+ paper-trading days)

| Criterion | Threshold | Source |
|---|---|---|
| Out-of-sample R-expectancy | > 0 | §31 |
| Profit factor | > 1.3 | §31 |
| Max drawdown | < 10% of account | §31 |
| Win rate (long-only v2) | > 35% | §31 |
| Per-setup coverage | At least 1 setup with > 100 trades showing positive expectancy | §30 |
| Rejected-trigger cohort | Underperforms executed cohort (gates not too loose) | R-28 |
| HOSTILE regime behavior | No entries, no false negatives | §22.3 |
| Slippage model | < 2% of trade value | §26 |

### Daily review checklist (per session)

Run after every paper-trading day:

1. **Open `daily-engine-report`** for the session date (existing v1 module).
2. **Open `v2-reporting.buildV2DailyReport`** for the same date.
3. Check verdict:
   - `POSITIVE_DAY` (expectancy > 0.05R, win rate > 40%) → continue.
   - `NEUTRAL_DAY` (expectancy in [-0.05, 0.05]) → continue, no action.
   - `NEGATIVE_DAY` (expectancy < -0.05R) → investigate root cause.
4. Check `rejectedTriggerCohort.gatesPotentiallyTooStrict`:
   - If `true` → the gates may be filtering out profitable trades. Consider relaxing.
   - If `false` → continue.
5. Check per-setup breakdown:
   - Any setup with < 30 trades → continue, do not judge yet.
   - Any setup with > 30 trades and negative expectancy → consider disabling.
6. Check `perRegime.HOSTILE.tradeCount`:
   - If > 0 → bug: HOSTILE should block entries. Investigate immediately.
7. Check max drawdown against the 10% threshold.
8. Update the rolling 30-day expectancy series in `forward-performance.ts`.

### Roll-forward (out-of-sample) criteria

After 30+ paper-trading days:

1. **Re-run `walk-forward-replay.runWalkForward`** on the full paper-trading history.
2. Compute the aggregate out-of-sample expectancy.
3. If positive AND profit factor > 1.3 AND max drawdown < 10% → eligible to promote.
4. If any criterion fails → iterate on the strategy, do not promote.

### Promotion procedure (paper → live)

1. Snapshot the `TradingProfileVersion` row (the v2 profile used in paper).
2. Create a new `TradingProfileVersion` with a separate profile ID (e.g., `LIVE_TSX_INTRADAY.v2`).
3. Update the account's active profile to the new version.
4. Enable `STRATEGY_V2_ENABLED=true` for the account.
5. Run for 1 live session, monitor closely.
6. After 1 week of live, do a full review.
7. If live metrics match paper within 10%, promote to full live operation.

### Rollback procedure (live → paper)

1. Set `STRATEGY_V2_ENABLED=false` for the account.
2. Switch the account's active profile back to the v1 version.
3. Review the v2 daily reports for the period where v2 was live to identify issues.
4. Fix the issues, re-run paper-trading for another 7+ days, repeat promotion procedure.

### What this phase does NOT deliver

- No code changes (all v2 logic is already implemented in Phases 1–11).
- No database changes.
- No new tests.

The phase is purely operational: the team uses the v2 modules built in earlier phases to monitor and decide.

---

## Modules used by Phase 12

| Module | Use |
|---|---|
| `momentum-score.ts` | Compute daily scores per trade |
| `market-regime.ts` | Verify HOSTILE blocking works correctly |
| `bar-state-machine.ts` | Verify exit reasons are recorded accurately |
| `gap-classifier.ts` | Verify gap-band classification matches expectations |
| `corp-action-gate.ts` | Verify corporate-action quarantines are correct |
| `consecutive-loss-monitor.ts` | Verify session locks fire correctly |
| `trade-planning.ts` | Verify plans carry v2 fields |
| `rejected-trigger-journal.ts` | Verify rejected triggers are recorded |
| `v2-runner.ts` | The orchestrator that runs all of the above |
| `walk-forward-replay.ts` | Out-of-sample measurement |
| `v2-reporting.ts` | Daily v2 metrics |

---

## Definition of "20–30 sessions" (per the implementation plan)

The v2 strategy is run for at least 20 paper-trading sessions (typically 4–5 weeks of weekday sessions). The 30-trade per setup minimum (per §30) requires approximately 30 days of paper trading if running 1 trade per day per setup; longer if the runner is more selective. Plan for 30+ sessions to ensure statistical significance per setup.

---

## v2 documentation deliverables (alongside this checklist)

Per the implementation plan §9 "Documentation Deliverables":

1. **Architecture diagram** (`tasks/strategy-v2-architecture.md`) — single-page diagram showing data flow from mandate → scoring → plan → state machine → exit.
   - Status: ⏳ to be created during Phase 12 if not already done.
2. **Promotion checklist** (`tasks/promotion-checklist-v2.md`) — this document.
   - Status: ✅ Phase 12.
3. **Developer doc** (`apps/web/docs/strategy-v2.md`) — developer-facing doc mapping strategy sections to code modules.
   - Status: ⏳ to be created during Phase 12 if not already done.

---

**End of Phase 12 deliverables.**