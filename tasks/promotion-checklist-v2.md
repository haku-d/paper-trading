# Strategy v2 Promotion Checklist

**Strategy:** TSX Short-Duration Momentum v2
**Strategy version ID:** `TSX_SHORT_DURATION_MOMENTUM.v2`
**Profile version ID:** `DEFAULT_TSX_INTRADAY.v2`
**Status:** Pre-promotion (paper trading)

This checklist is the operational document for the v2 paper-trading rollout and live promotion. It is used by the operator daily and referenced whenever a decision gate is reached.

---

## Part 1 — Daily review (every paper-trading day)

Run after the session close. Estimated time: 15 minutes.

### Step 1: Open the daily engine reports

- **`daily-engine-report.buildDailyEngineReport`** (existing v1 module) — high-level event counts.
- **`v2-reporting.buildV2DailyReport`** (Phase 11) — v2-specific metrics.

### Step 2: Check the verdict

| Verdict | Condition | Action |
|---|---|---|
| `POSITIVE_DAY` | expectancy > 0.05R AND win rate > 40% | Continue. |
| `NEUTRAL_DAY` | expectancy in [-0.05, 0.05] | Continue, no action. |
| `NEGATIVE_DAY` | expectancy < -0.05R | Investigate root cause. Check setups, regime, gaps. |
| `NO_TRADES` | 0 trades | Normal on light-volume days. No action unless persistent. |

### Step 3: Check `rejectedTriggerCohort.gatesPotentiallyTooStrict`

- **`true`:** the gates may be filtering out profitable trades. Consider relaxing the regime-score threshold (75/80) by 5 points temporarily and re-running.
- **`false`:** continue.

### Step 4: Per-setup breakdown

| Setup | Trade count | Action |
|---|---|---|
| Any setup | < 30 trades | Do not judge; continue. |
| Any setup | 30+ trades, positive expectancy | Continue. |
| Any setup | 30+ trades, negative expectancy | **Consider disabling the setup** in the runner config. |

### Step 5: Per-regime breakdown

- **`HOSTILE.tradeCount` should be 0.** If any trade was taken in HOSTILE regime, that's a bug — investigate immediately. The runner should have blocked it.
- `SUPPORTIVE.tradeCount` and `NEUTRAL.tradeCount` should be > 0 over time.

### Step 6: Per-gap-band breakdown

- `EXCLUDED.tradeCount` should be 0. If a trade was taken in EXCLUDED gap band, that's a bug.
- `ELEVATED.tradeCount` should match the count of trades that passed the elevated-score gate.

### Step 7: Per-exit-reason distribution

Look for anomalies:
- High `BAR_1` percentage (> 40%) → setups are too aggressive. Tighten the entry criteria.
- High `TIME_STOP` / `BAR_5` percentage (> 50%) → trades aren't moving enough in the holding window.
- High `STOP` percentage (> 60%) → risk/reward calibration is off.

### Step 8: Max drawdown check

Compare the day's drawdown against the rolling 30-day max drawdown. If today's drawdown > 5% of account, escalate. If the rolling 30-day max drawdown > 10% of starting equity, halt paper trading and review.

### Step 9: Update rolling expectancy series

Append today's paper-trading expectancy to the `forward-performance.ts` rolling 30-day series. This is the time-series input to the walk-forward harness.

### Step 10: Daily journal entry

Record the day's outcome in the engine journal. The existing `generateAndJournalDailyEngineReport` handles this; supplement with v2 metrics from `v2-reporting.ts`.

---

## Part 2 — End-of-week review (every Friday)

1. **Re-run `walk-forward-replay.runWalkForward`** on the week's paper-trading history.
2. Compute the rolling 30-day out-of-sample expectancy.
3. If **negative for 3 consecutive weeks** → halt paper trading, escalate to strategy review.
4. If **stable positive** for 5+ weeks → eligible for promotion review (Part 3).

---

## Part 3 — Promotion review (after 30+ paper-trading days)

The strategy is eligible to promote from paper to live if **all** of the following criteria are met:

| Criterion | Threshold | How to measure |
|---|---|---|
| Out-of-sample R-expectancy | > 0 | `walk-forward-replay.runWalkForward` aggregate |
| Profit factor | > 1.3 | `walk-forward-replay.runWalkForward` aggregate |
| Max drawdown | < 10% of starting account | Manual review of `daily-engine-report` |
| Win rate | > 35% | `walk-forward-replay.runWalkForward` aggregate |
| Per-setup coverage | At least 1 setup with > 100 trades showing positive expectancy | `walk-forward-replay.runWalkForwardFiltered({ setup })` |
| Rejected-trigger cohort | Underperforms executed cohort (gates not too loose) | `v2-reporting.buildV2DailyReport` rejectedTriggerCohort.gatesPotentiallyTooStrict |
| HOSTILE regime behavior | 0 entries in HOSTILE | `v2-reporting.buildV2DailyReport` perRegime.HOSTILE.tradeCount |
| Slippage model | < 2% of trade value (median) | Forward performance log |

If any criterion fails, the strategy is **not eligible** to promote. Iterate on the strategy and re-test in paper trading.

---

## Part 4 — Promotion procedure (paper → live)

When all criteria are met:

1. **Snapshot the v2 profile.** Take a `TradingProfileVersion` row of `DEFAULT_TSX_INTRADAY.v2` (the v2 profile used in paper). Save it as the "v2 paper baseline" for later comparison.
2. **Create a new v2 live profile.** Create a new `TradingProfileVersion` with profileId = `LIVE_TSX_INTRADAY.v2`, copying the same parameters. The new profile has a different `profileVersionId` (e.g., `LIVE_TSX_INTRADAY.v2.001`) so journal entries distinguish paper from live.
3. **Switch the account's active profile** to the new live version.
4. **Enable `STRATEGY_V2_ENABLED=true`** for the account (set via env var or per-account flag).
5. **Run for 1 live session** with the operator watching. Do not exceed $1,500 exposure per trade.
6. **After 1 week of live**, do a full review:
   - Compare live metrics to paper metrics. If divergence > 10%, rollback.
   - If divergence < 10%, continue.
7. **After 1 month of live**, do a full promotion review (Part 3 again). Promote to full live operation if all criteria still met.

---

## Part 5 — Rollback procedure (live → paper)

If live performance diverges from paper or risk limits are exceeded:

1. **Set `STRATEGY_V2_ENABLED=false`** for the account (env var or per-account flag).
2. **Switch the account's active profile** back to the v1 version.
3. **Review the v2 daily reports** for the period where v2 was live to identify issues.
4. **Fix the issues**, re-run paper-trading for another 7+ days, repeat Part 4.

If drawdown exceeds 15% in a single live session, immediately disable the account's v2 flag and contact the strategy owner.

---

## Part 6 — Risk limits (live operation)

These limits apply once the strategy is live:

| Limit | Value | Action on breach |
|---|---|---|
| Daily hard loss | -$100 | Block new entries (existing daily-loss-monitor) |
| Consecutive losses | 3 | Block new entries for the session (consecutive-loss-monitor) |
| Max drawdown | 10% of starting equity | Disable v2 flag, revert to v1 |
| Single-trade risk | $15 (default cap) | Hard cap in profile |
| Position cap | 2 simultaneous (initial) | Hard cap in profile |
| Slippage | < 2% of trade value | Hard cap in profile |

---

## Part 7 — Operator responsibilities

The paper-trading operator is responsible for:

- Running the runner every market day (9:30–16:00 ET).
- Completing the daily review (Part 1) every weekday.
- Completing the end-of-week review (Part 2) every Friday.
- Reporting any anomalies to the strategy owner within 24 hours.
- Maintaining the strategy owner on any regime / market condition changes.
- Backing up the daily engine reports and walk-forward harness output.

---

## Sign-off

When the strategy is ready to promote from paper to live:

| Role | Name | Date | Signature |
|---|---|---|---|
| Operator | | | |
| Strategy owner | | | |
| Risk manager | | | |

When all three have signed, the strategy is approved for live promotion per Part 4.

---

**End of promotion checklist.**