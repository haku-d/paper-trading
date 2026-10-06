# TSX Short-Duration Momentum Strategy v2 — Resolved Ambiguities (Phase 0)

**Status:** Phase 0 deliverable
**Strategy version:** `TSX_SHORT_DURATION_MOMENTUM.v2`
**Document purpose:** Resolve every ambiguity flagged in the v2 review before coding begins. Each rule below is **testable** (i.e., has a numeric threshold or a deterministic definition) and includes a worked example.

This addendum **modifies** `tasks/tsx-short-duration-momentum-strategy-v2.md` for the items listed. Items not listed retain their v2 wording unchanged.

---

## Resolution Format

Every resolved item follows this template:

```
**Source:** <section in v2 doc>
**v2 wording:** <quoted or paraphrased>
**Resolution:** <deterministic rule>
**Example:** <worked example showing the rule firing and not firing>
**Tests:** <list of test cases that lock the rule in>
```

---

## R-01 — Section 1a: Daily-loss lock interaction with open positions

**Source:** v2 §2 (Rule Priority) + §3.2 (Daily hard-loss rule)
**v2 wording:** "Existing positions remain governed by their protective stops and exit plans; do not widen stops to avoid realizing the daily loss."
**Resolution:** When the daily-loss kill switch activates, open positions are **not** force-closed. They continue to obey:
1. Their stored protective hard stop (§2 priority 2)
2. Their setup invalidation exit (§2 priority 4)
3. Their profit target (§2 priority 5)
4. Their time-stop (§2 priority 6)
5. Their continuation extension (§2 priority 7)

The kill switch only blocks **new entries**. Closing an open position because the daily-loss lock fired is a strategy violation.

**Example:**
- Daily loss reaches −$100 at 10:35 Calgary time.
- An open position in BTE.TO has protective stop at $7.10, target at $7.40, entry at $7.20.
- At 10:40, price drops to $7.10 → protective stop fires → realized loss booked against the daily total.
- The runner does **not** manually close at 10:35 just because the lock tripped; it waits for the protective stop, the state machine, or the end-of-day forced exit.

**Tests:**
- `bar-state-machine.test.ts`: When `dailyLossLockActive=true` AND position is open AND bar state has no exit condition → decision is `HOLD`, not `EXIT`.
- `risk-evaluation.test.ts`: When `dailyLossLockActive=true` AND a new setup triggers → decision is `REJECT` with reason `RISK_KILL_SWITCH_ACTIVE` (existing code path, no change).

---

## R-02 — Section 8: "Structural low" of the prior completed bar

**Source:** v2 §20 (Continuation Gate)
**v2 wording:** "Latest completed bar does not close below the prior completed bar's structural low."
**Resolution:** "Structural low" = the `low` field of the **immediately preceding completed 5-minute bar**.

For the entry bar (Bar 0) being the trigger bar, the "prior completed bar" for the Bar 1 evaluation is the entry bar itself (Bar 0). For Bar 2, it's Bar 1. Etc.

**Example:**
- Bar 0 (trigger close): low = $8.40
- Bar 1 close: $8.55, low = $8.45 → Bar 1 close > Bar 0 low → clause passes
- Bar 1 close: $8.30, low = $8.30 → Bar 1 close ≤ Bar 0 low → clause fails (close below structural low)

**Tests:**
- `bar-state-machine.test.ts`:
  - Bar 3 evaluation: previous bar low = $8.40, current bar close = $8.55 → clause passes.
  - Bar 3 evaluation: previous bar low = $8.40, current bar close = $8.35 → clause fails.

---

## R-03 — Section 8: VWAP Reclaim minimum depth

**Source:** v2 §14 (Setup C — VWAP Reclaim)
**v2 wording:** "Previous completed candle is at or below VWAP" — does not specify how far below.
**Resolution:** A VWAP Reclaim candidate requires:
- Prior completed bar close ≤ VWAP − (0.25 × 5-min ATR14)
- This filters out single-tick crosses and shallow dips that often turn into fades rather than reclaims.

**Example:**
- VWAP = $15.00, 5-min ATR14 = $0.20
- Prior bar close = $14.94 → $14.94 ≤ $15.00 − $0.05 = $14.95 → reclaim candidate ✓
- Prior bar close = $14.98 → $14.98 > $14.95 → NOT a valid reclaim (insufficient depth; treat as a setup that did not trigger).

**Tests:**
- Setup C detector: prior close $14.94 (ATR $0.20) → returns "RECLAIM" setup.
- Setup C detector: prior close $14.98 (ATR $0.20) → returns "NOT REPLAY" (too shallow).

---

## R-04 — Section 8: Pullback in Trend — established intraday uptrend

**Source:** v2 §15 (Setup D — Pullback in Trend)
**v2 wording:** "Price is in an established intraday uptrend" — narrative term.
**Resolution:** All three conditions must be true to count as an established intraday uptrend:
1. **Higher-high/higher-low sequence:** since today's session open, the price has printed at least one higher-high AND at least one higher-low on completed 5-minute bars.
2. **EMA20 > EMA50 on the most recent bar:** EMA20 must be above EMA50 on the latest completed bar (5-min timeframe).
3. **Pullback depth:** The pullback's low is within (0.5 × 5-min ATR14) of EMA20.

**Example:**
- Today's bars (5-min): HHs printed at 09:55, 10:15, 10:35. HLs at 10:00, 10:20, 10:40.
- Latest bar close above EMA20, EMA20 > EMA50.
- Latest pullback low = $9.92, EMA20 = $10.00, ATR14 = $0.15 → 0.5 × $0.15 = $0.075 → $10.00 − $9.92 = $0.08 > $0.075 → pullback too deep → NOT a valid pullback.
- A subsequent pullback low of $9.95 → $10.00 − $9.95 = $0.05 ≤ $0.075 → valid pullback.

**Tests:**
- Setup D detector: HH+HL sequence detected, EMA20 > EMA50, pullback within ATR tolerance → returns "PULLBACK" setup.
- Setup D detector: HH+HL sequence detected, EMA20 < EMA50 → returns "NO SETUP" (trend not established).
- Setup D detector: HH+HL sequence, EMA20 > EMA50, pullback low > 0.5×ATR below EMA20 → returns "NO SETUP" (pullback too deep for trend rejection).

---

## R-05 — Section 8: Compression breakout — qualifying compressed range

**Source:** v2 §16 (Setup E — Compression Breakout)
**v2 wording:** "Recent completed bars form a qualifying compressed range" — undefined.
**Resolution:** A compressed range is defined as:
- The high-low range over the **last 8 completed 5-minute bars** (excluding the trigger bar) is **≤ 1.0 × 5-min ATR14**.
- The compression midpoint is within (1.0 × 5-min ATR14) of VWAP.
- The trigger bar's high is the breakout level.

**Example:**
- Last 8 bars (excluding trigger): range = $9.85 → $9.95 = $0.10
- 5-min ATR14 = $0.12 → 1.0 × ATR14 = $0.12 → $0.10 ≤ $0.12 → compressed ✓
- Compression midpoint = $9.90, VWAP = $9.93, ATR14 = $0.12 → |$9.90 − $9.93| = $0.03 ≤ $0.12 → within VWAP ✓
- A different scenario: range = $0.15 → $0.15 > $0.12 → NOT compressed (too wide).

**Tests:**
- Setup E detector: range = $0.10 over 8 bars, ATR = $0.12 → returns "COMPRESSION" setup.
- Setup E detector: range = $0.15 over 8 bars, ATR = $0.12 → returns "NO SETUP" (range too wide).
- Setup E detector: range = $0.10, ATR = $0.12, but midpoint > 1.0×ATR from VWAP → returns "NO SETUP" (extended from VWAP).

---

## R-06 — Section 8: Breakout Retest — validated breakout level

**Source:** v2 §13 (Setup B — Breakout Retest)
**v2 wording:** "Validated breakout level" — undefined.
**Resolution:** A breakout level is "validated" when ALL of the following are true:
1. The breakout level was previously broken by a **clean Breakout setup** (§12) whose trigger candle is still within the recent 24-bar lookback.
2. After the breakout, price has remained within (2.0 × 5-min ATR14) of the breakout level for at least the past 4 completed bars (i.e., the level has been respected, not run away).
3. The retest bar's low is within (0.5 × 5-min ATR14) below the breakout level.

**Example:**
- Breakout level = $8.50 (broken by a Clean Breakout 15 bars ago)
- Last 4 bars: closes between $8.45 and $8.60 → within 2.0 × ATR14 ($0.16) of $8.50 → level respected ✓
- Retest bar low = $8.46 → $8.50 − $8.46 = $0.04 ≤ 0.5 × $0.08 = $0.04 → on tolerance boundary → counts as retest ✓

**Tests:**
- Setup B detector: breakout 15 bars ago, 4 bars of respect, retest within ATR tolerance → returns "RETEST" setup.
- Setup B detector: breakout 30 bars ago → returns "NO SETUP" (too old).
- Setup B detector: 4 bars but price ran to $8.75 (> 2.0×ATR from breakout) → returns "NO SETUP" (level abandoned).

---

## R-07 — Section 20: Replace "irrational" clause with a numeric rule

**Source:** v2 §20 (Continuation Gate)
**v2 wording:** "Remaining resistance headroom is positive and does not make continued holding irrational relative to the remaining target."
**Resolution:** Replace the "irrational" clause with this numeric rule:

> **Continuation passes the headroom clause if and only if:**
> - Remaining target distance ≥ (0.5 × R per share)
> - OR current unrealized R ≥ +1.5R (i.e., the trade has already banked enough to make further holding worthwhile)

Where:
- Remaining target = `targetPrice − currentClose` for fixed-target models
- R per share = `entryPrice − stopPrice`
- Current unrealized R = `(currentClose − entryPrice) / R per share`

If neither condition is true → clause fails → continuation gate fails → exit.

**Example:**
- Entry = $8.47, Stop = $8.35, Target = $8.71 (2R)
- R per share = $0.12, current close = $8.66
- Remaining target = $8.71 − $8.66 = $0.05
- 0.5 × R per share = $0.06
- Remaining target ($0.05) < 0.5 × R per share ($0.06) AND current R = ($8.66 − $8.47) / $0.12 = 1.58R which is ≥ 1.5R → clause PASSES (the trade has banked enough)
- A different scenario: current close = $8.50 → remaining target = $0.21 ≥ $0.06 → clause passes
- Failure scenario: current close = $8.58 → remaining target = $0.13 ≥ $0.06 → still passes (boundary case). For this to fail, remaining target < $0.06 AND current R < 1.5R, which only happens when the trade is essentially flat.

**Tests:**
- `bar-state-machine.test.ts`:
  - Remaining target = $0.05, current R = 1.58R → clause passes.
  - Remaining target = $0.04, current R = 0.30R → clause fails → continuation gate fails → EXIT.

---

## R-08 — Section 22: HOSTILE regime edge cases

**Source:** v2 §22.2 (Regime classification)
**v2 wording:** "Negative current-session momentum" not defined.
**Resolution:** Define "negative current-session momentum" precisely:

> **Negative current-session momentum = (currentPrice − sessionOpenPrice) / sessionOpenPrice < −0.30%**

Where sessionOpenPrice = the regular-session open price for the proxy (or the first available completed bar if open is unknown).

**Example:**
- Session open = $22,000 (TSX composite), current price = $21,900 → ($21,900 − $22,000) / $22,000 = −0.45% → negative ✓
- Session open = $22,000, current price = $21,950 → −0.23% → not negative by this definition
- Combined with §22.2's other HOSTILE condition: price < VWAP AND EMA20 < EMA50 → HOSTILE confirmed

**Tests:**
- `market-regime.test.ts`:
  - Session change = −0.45%, price < VWAP, EMA20 < EMA50 → HOSTILE.
  - Session change = −0.23%, price < VWAP, EMA20 < EMA50 → NOT HOSTILE by this clause alone (NEUTRAL).
  - Session change = −0.10% but price below opening-range low AND price < VWAP → HOSTILE (different clause path).

---

## R-09 — Section 9: "Near resistance" headroom gate

**Source:** v2 §9 (Universal No-Trade Gates) and §10.4 (Structure quality)
**v2 wording:** "Nearest meaningful resistance does not provide enough headroom for the selected target model" — undefined.
**Resolution:** Define headroom as:

> **Sufficient headroom = nearest resistance is at least (1.0 × R per share) above the entry price**
> - For Model F (Fixed 2R target): headroom required = 2.0 × R (target must be reachable before resistance)
> - For Model P (Partial + Runner): headroom required = 1.0 × R (partial target must be reachable)
> - If nearest resistance is closer than the model's required headroom, the trade is rejected.

**Example:**
- Entry = $8.47, Stop = $8.35, R per share = $0.12
- Nearest resistance = $8.55
- Required headroom (Model F) = 2.0 × $0.12 = $0.24 → $8.55 − $8.47 = $0.08 < $0.24 → REJECTED (insufficient headroom for 2R target)
- A different scenario: nearest resistance = $8.75 → $8.75 − $8.47 = $0.28 ≥ $0.24 → ACCEPTED

**Tests:**
- `chart-signal-entry.test.ts` (headroom factor):
  - Nearest resistance = $8.55, target = $8.71 → headroom insufficient → structure quality = 0.
  - Nearest resistance = $8.75, target = $8.71 → headroom sufficient → structure quality varies based on other clauses.

---

## R-10 — Section 22.3: HOSTILE regime → no new long entries

**Source:** v2 §22.3 (Trading rule by regime)
**v2 wording:** "HOSTILE: no new long entries in Strategy v2"
**Resolution:** When regime = `HOSTILE`:
1. All in-progress setups are transitioned to state `INVALIDATED` with reason code `REGIME_HOSTILE_NO_ENTRY`.
2. The runner's main loop short-circuits before evaluating any new setup signals.
3. The daily-loss and consecutive-loss monitors continue to run normally (positions can still exit via protective stops).
4. The HOSTILE state must be re-evaluated on every bar observation cycle (it can change intraday).

**Tests:**
- `market-regime.test.ts`: regime = HOSTILE → `regimeGate` returns `allowed: false`.
- `autonomous-chart-signal-runner-v2.test.ts`: regime = HOSTILE at decision time → no `TradePlan` produced regardless of signal quality.

---

## R-11 — Section 27.1: Trigger-time vs entry-time semantics

**Source:** v2 §17 (Trade plan snapshot) and §27.1 (Journal fields)
**v2 wording:** Mixed usage of "trigger bar timestamp" and "trigger time" without precise definition.
**Resolution:**
- **`triggerTime`** (in journal) = the **close-time of the trigger bar** (the first moment the strategy could have detected the trigger).
- **`entryTime`** (in journal) = the **wall-clock time of fill** (when the order actually executed).
- **`triggerBarTimestamp`** (in trade plan) = the bar's `time` field as stored in the bar stream.

For a 5-min bar with `time = 1716148800` (Unix seconds, 09:30:00 ET open of a bar), `triggerTime = 1716148800 + 300 = 1716149100` (close of that bar at 09:35:00 ET). Entry-time is then a few seconds after that, depending on order routing.

**Example:**
- Trigger bar: opens 09:30:00 ET, closes 09:35:00 ET
- Strategy detects trigger at 09:35:00 ET (the close-time)
- Order submitted at 09:35:01 ET, fills at 09:35:03 ET
- `triggerTime = 09:35:00 ET`
- `entryTime = 09:35:03 ET`
- `entryDelay = 3 seconds` (a tracked metric for slippage analysis)

**Tests:**
- `trade-planning-v2.test.ts`: trade plan with `triggerBarTimestamp = 09:30:00` and `triggerTime = 09:35:00` parses correctly.
- Journal test: `triggerTime !== entryTime` for filled orders (unless instantaneous).

---

## R-12 — Section 26: Out-of-sample walk-forward specification

**Source:** v2 §26 (Backtest and Replay Requirements)
**v2 wording:** "Net out-of-sample expectancy" — no formal definition of how OOS is constructed.
**Resolution:** Define walk-forward explicitly:

> **Walk-forward parameters:**
> - **Training window:** last N closed trades (default N=30) used to estimate per-setup expectancy.
> - **Test window:** next M closed trades (default M=30) used to compute out-of-sample metrics.
> - **Step:** advance by K trades (default K=10) and recompute.
> - **No-lookahead:** all features (VWAP, EMA, ATR, score, gap, regime) are computed using only information available at each bar's close-time.
> - **No survivorship bias:** symbols that were delisted, halted, or had corporate actions during the test window are excluded from BOTH the training and test windows for that day onward.

The **aggregate** out-of-sample expectancy is the average of per-fold test-window expectancies, weighted by trade count.

**Example:**
- Total available backtest trades: 200
- Training window: 30, test window: 30, step: 10
- Folds: [1-30 / 31-60], [11-40 / 41-70], [21-50 / 51-80], ..., [171-200 / 201-230 doesn't exist] → 17 valid folds
- Each fold's test-window R-expectancy is computed
- Aggregate OOS expectancy = mean of 17 test-window expectancies

**Tests:**
- `walk-forward-replay.test.ts`:
  - 100-trade synthetic stream → produces correct fold count.
  - Single-fold metrics match direct `computeMetrics` output.
  - Aggregate stability calculation is correct.

---

## R-13 — Section 26: Cost modeling — partial fill probability

**Source:** v2 §26 (Required cost modeling)
**v2 wording:** Lists cost modeling items but missing partial fills.
**Resolution:** Add partial-fill modeling to the cost-modeling requirements:

> **Partial fill modeling rule:**
> - When the planned order notional exceeds (0.5 × current 5-min bar dollar volume), assume:
>   - **Probability of full fill** = `max(0, 1 − (plannedNotional / barDollarVolume) × 0.5)`
>   - **Probability of partial fill** = remaining probability up to `(1 − 0.25)` floor
>   - **Probability of no fill** = max(0, plannedNotional / barDollarVolume − 1) × 0.5 (capped at 0.25)
> - On partial fills, assume the residual unfilled quantity is filled at the **next bar's VWAP-adjusted price** with a 0.5 × ATR14 additional slippage penalty.
> - This is a backtest-only assumption; live trading executes whatever the broker fills.

**Example:**
- Planned order notional = $1,500
- Current 5-min bar dollar volume = $100,000
- Planned / bar = 1.5% — well within tolerance, assume 100% fill, no partial modeling
- A different scenario: planned $1,500, bar volume $2,000 → planned / bar = 75% → high probability of partial fill
- Probability full fill = max(0, 1 − 0.75 × 0.5) = 0.625
- Probability no fill = max(0, 0.75 − 1) × 0.5 = 0 (capped at 0 since ratio < 1)

**Tests:**
- `walk-forward-replay.test.ts`: planned notional 75% of bar volume → simulated trade records partial fill with slippage.

---

## R-14 — Section 9: Bar 1 failure — ordering with structural invalidation

**Source:** v2 §19.1 (Bar 1)
**v2 wording:** Lists three exit conditions as alternatives ("any of the following").
**Resolution:** Confirm the v2 wording is correct: the three conditions are alternatives. **The first violated condition determines the exit reason**, in this priority order:
1. Setup invalidation (structural break) → `BAR_1_FAILURE_SETUP_INVALIDATION`
2. Entry − 0.50R threshold → `BAR_1_FAILURE_RISK_MULTIPLE`
3. Trigger condition reversal (setup-specific) → `BAR_1_FAILURE_TRIGGER_REVERSED`

If multiple fire simultaneously, the structural invalidation reason is preferred (it carries more diagnostic weight).

**Example:**
- Entry = $8.47, Stop = $8.35, Invalidation = $8.36
- Bar 1 close = $8.34 → close < invalidation AND close < Entry − 0.5R = $8.41
- Both fire; record `BAR_1_FAILURE_SETUP_INVALIDATION` (higher priority).

**Tests:**
- `bar-state-machine.test.ts`:
  - Close < invalidation AND close ≤ Entry − 0.5R → reason = `BAR_1_FAILURE_SETUP_INVALIDATION`.
  - Close > invalidation AND close ≤ Entry − 0.5R → reason = `BAR_1_FAILURE_RISK_MULTIPLE`.

---

## R-15 — Section 5: Gap-band thresholds

**Source:** v2 §5.2 (Gap bands)
**v2 wording:** Three bands at 3% and 8%.
**Resolution:** Confirm:
- **|Gap| < 3%:** standard treatment; setup triggers allowed without additional constraint.
- **3% ≤ |Gap| ≤ 8%:** elevated-risk band; setup triggers allowed, but only if `score ≥ minScoreSupportive + 5` (i.e., score must exceed the SUPPORTIVE regime threshold by 5 points).
- **|Gap| > 8%:** excluded from Strategy v2 entirely; no setups triggered regardless of score.

**Example:**
- Gap = +5% (elevated); SUPPORTIVE regime min = 75 → required score for this trade = 80
- A setup scoring 78 → rejected due to elevated gap (does not meet 80).
- A setup scoring 82 → accepted despite elevated gap.

**Tests:**
- `gap-classifier.test.ts`:
  - gap = +5% → band = ELEVATED, allowed = true, required score = SUPPORTIVE min + 5.
  - gap = +9% → band = EXCLUDED, allowed = false.
- `autonomous-chart-signal-runner-v2.test.ts`: setup scoring 78 with elevated gap → rejected with reason `GAP_ELEVATED_SCORE_BELOW_REQUIRED`.

---

## R-16 — Section 6.2: Corporate-action quarantine

**Source:** v2 §6.2 (Corporate actions)
**v2 wording:** Lists corporate actions but does not define "recent" or "pending".
**Resolution:** Define precise windows:

> **Quarantine triggers:**
> - **Stock split or consolidation:** symbol quarantined for ±5 trading days around the event.
> - **Special distribution > 5% of price:** symbol quarantined for ±2 trading days.
> - **Symbol/exchange change:** symbol quarantined until 5 trading days after the change, AND all historical bars are re-validated.
> - **Merger consideration:** symbol quarantined from announcement date until 5 trading days after resolution (or deal close, whichever is earlier).
> - **Halt or resumption with discontinuous pricing:** symbol quarantined for 2 trading days after resumption; intraday bars during the halt are invalid.

If a symbol is quarantined, it is excluded from the candidate pool until the quarantine window expires.

**Example:**
- Stock split announced for 2024-06-15.
- Symbol quarantined from 2024-06-10 to 2024-06-20 (inclusive).
- On 2024-06-21, if no further events, the symbol returns to the candidate pool (after bar re-validation).

**Tests:**
- `corp-action-gate.test.ts` (Postgres):
  - Symbol with split 3 days ago → `excluded = true`.
  - Symbol with split 6 days ago → `excluded = false`.
  - Symbol with pending merger announcement → `excluded = true`.

---

## R-17 — Section 3.4: Lock-conflict resolution

**Source:** v2 §3.4 (Conflict resolution)
**v2 wording:** "Whichever triggers first blocks new trading."
**Resolution:** Both daily-loss and consecutive-loss monitors write to `EngineKillSwitch` independently. The order of evaluation matters only for which kill switch is created first if both conditions are met simultaneously — but in practice:
- Daily-loss check runs **at every position close** (existing behavior in `daily-loss-monitor.ts`).
- Consecutive-loss check runs **at every position close**, parallel to daily-loss.

The runner consults `EngineKillSwitch` to decide whether to allow new entries. **Both kill-switch records are honored** — a new entry is blocked if EITHER kill switch is active.

**Example:**
- Trade #4 closes at a loss of $25. `consecutiveLosses = 3` → consecutive-loss kill switch fires.
- Daily P&L = −$95 (still above the −$100 limit) → daily-loss kill switch NOT fired.
- Result: `EngineKillSwitch` has 1 active record (consecutive-loss).
- New entries blocked until session reset.
- Next trade would close the daily P&L to −$125 → daily-loss kill switch also fires → now 2 active records.
- Both records cleared at next session open.

**Tests:**
- `daily-loss-monitor.test.ts` (existing): verify kill-switch behavior.
- `consecutive-loss-monitor.test.ts` (new): verify 3 consecutive losses → kill switch fires.
- `risk-evaluation.test.ts`: when BOTH kill switches are active → risk decision is `REJECT` regardless of other inputs.

---

## R-18 — Section 28: Strategy-version identifier

**Source:** v2 (no explicit version identifier in the doc itself; needed for journal attribution)
**Resolution:** Define the v2 strategy-version string:

> **Strategy version ID:** `TSX_SHORT_DURATION_MOMENTUM.v2`
> **Profile version ID:** `DEFAULT_TSX_INTRADAY.v2`
> **Policy version ID:** `risk-policy.v2`
> **Plan contract version:** `plan-boundary.v3`
> **Strategy contract version:** `strategy-boundary.v2`
> **Quality contract version:** `quality-boundary.v2`

Every `TradePlanRecord`, `SetupSignalRecord`, `QualityDecisionRecord`, `RiskDecisionRecord`, and `EngineJournalEntry` must carry a non-null `strategyVersionId` field. The `strategyVersionId` is **immutable** after the trade plan is persisted.

The strategy-version ID is propagated through:
- `StrategyVersion` table (Prisma) — one row per strategy version, with metadata (created_at, profile_version_id, policy_version_id, contract versions)
- `trading-profile-repository.ts` — resolves the active strategy version for a given profile
- All journal events — `strategyVersionId` is a required field

**Example:**
- A trade triggered under v2 has `strategyVersionId = "TSX_SHORT_DURATION_MOMENTUM.v2"`.
- A trade triggered under v1 (before flag flip) has `strategyVersionId = "TSX_SHORT_DURATION_MOMENTUM.v1"`.
- The promotion criteria (§31) only consider trades with `strategyVersionId = "TSX_SHORT_DURATION_MOMENTUM.v2"` and `profileVersionId = "DEFAULT_TSX_INTRADAY.v2"`.

**Tests:**
- `trading-profile.test.ts`: profile loader includes `strategyVersionId` in default.
- `trade-planning-v2.test.ts`: every persisted plan has non-null `strategyVersionId`.

---

## R-19 — Section 24: Setup-precedence interpretation

**Source:** v2 §11 (Setup Library) + §18 (Setup Priority)
**v2 wording:** Setup list ordered 1–5 with the same ordering implied in §18. Contradicts §24 which says ranking is data-driven.
**Resolution:** Confirm that **the v2 numbered list (1. Breakout Retest, 2. VWAP Reclaim, 3. Clean Breakout, 4. Pullback in Trend, 5. Compression Breakout) is for historical hypothesis only.**

When two setups trigger on the same bar and both pass all gates, the runner:
1. Selects the setup with the **higher data-driven ranking score** (computed by Phase 10's walk-forward harness).
2. If both setups have no ranking data yet (early research), use the v2 ordering as a tiebreaker.
3. Never let the v2 ordering override an existing data-driven ranking.

The `promotion.ts` evaluation uses the **most recent data-driven ranking** (rolling 30-trade window by default). The v2 numbering is preserved in the database as `setupOrder` for audit but is not used for selection.

**Example:**
- Setup A (Breakout Retest) and Setup B (VWAP Reclaim) both trigger on bar T.
- Phase 10 has produced ranking data: Breakout Retest R-expectancy = +0.15R, VWAP Reclaim R-expectancy = +0.08R.
- Runner selects Breakout Retest.
- If both have 0 trades (no data), runner uses v2 ordering: Breakout Retest (order 1) > VWAP Reclaim (order 2) → selects Breakout Retest.

**Tests:**
- `autonomous-chart-signal-runner-v2.test.ts`:
  - Two setups trigger, one has data-driven rank > other → higher-rank setup selected.
  - Two setups trigger, both have no data → v2 ordering used (Breakout Retest > VWAP Reclaim).

---

## R-20 — Section 4: Max-position cap rationale

**Source:** v2 §3 (Account Framework)
**v2 wording:** "Maximum simultaneous positions: 2 initially; Hard maximum open positions: 3."
**Resolution:** Document the rationale inline in the profile schema:

> **Position cap scaling rule:**
> - At <$10K equity: use `maxPositions = 2` (preferred)
> - At $10K–$25K equity: allow `maxPositions = 3`
> - At $25K+ equity: position cap is determined by `maxGrossExposurePct` and `maxOpenRiskPct` (no longer a hard number)
> - The cap is a function of account size AND concurrent correlation risk (sector concentration rule from §20 still applies).

The profile schema will include a comment block describing this rationale. The default profile (starting $5K) uses `maxPositions = 2`.

**Example:**
- Account = $5K → max = 2 (initial).
- Account = $12K → max = 3 allowed.
- Account = $30K → max = (maxGrossExposurePct × $30K) / averagePositionNotional, capped at no more than 5 simultaneously for correlation reasons.

**Tests:**
- `trading-profile.test.ts`: schema comment validates against the rationale.
- Manual review of profile loader with various equity levels (no automatic scaling in v2 — operator must update profile; documented in `promotion.md`).

---

## R-21 — Section 17: Order-type and entry-expiry fields

**Source:** v2 §17 (Trade plan fields) and §27.1 (Journal fields)
**v2 wording:** Trade plan field list doesn't include `entryExpiryAt` or `orderType`.
**Resolution:** Add these fields to the trade plan and journal:

> **Trade plan additions (added to §17 list):**
> - `entryExpiryAt`: timestamp by which the entry order must fill; if not filled by this time, the plan is auto-cancelled.
> - `orderType`: `"MARKET"` or `"LIMIT"` (initial v2 uses `LIMIT` for entry; market orders are an anti-pattern for this holding period).
>
> **Journal additions (added to §27.1 list):**
> - `orderType`: matches the trade plan
> - `entryExpiryAt`: matches the trade plan
> - `fillStatus`: `"FULL"` | `"PARTIAL"` | `"NONE"`
> - `slippageBps`: measured slippage vs. planned entry price (in basis points)

Default entry expiry: 1 completed bar after the trigger bar (i.e., `entryExpiryAt = triggerBarTimestamp + barIntervalMinutes`).

**Example:**
- Trigger bar closes at 09:35:00 ET, `barIntervalMinutes = 5`.
- `entryExpiryAt = 09:40:00 ET` (one full 5-min bar later).
- If limit order not filled by 09:40:00 ET → plan auto-cancelled, signal transitions to `EXPIRED`.
- A different scenario: filled at 09:36:30 ET, fully filled, slippage = 5 bps → recorded in journal.

**Tests:**
- `trade-planning-v2.test.ts`: plan with `entryExpiryAt` past current time → rejected by execution layer.
- Journal test: filled trade records `fillStatus: "FULL"`, `slippageBps: 5`.

---

## R-22 — Section 19: Bar 5 mandatory exit and hard-stop priority

**Source:** v2 §19.4 and §21 (Maximum time stop)
**v2 wording:** "Exit unconditionally if still open, unless a higher-priority hard-stop or target exit already occurred."
**Resolution:** Confirm the rule priority at Bar 5:

> **Rule priority at Bar 5 close:**
> 1. If hard stop has fired → record the hard-stop exit (do not record Bar 5 exit).
> 2. Else if target has fired → record the target exit (do not record Bar 5 exit).
> 3. Else if setup invalidation occurred → record the setup-invalidation exit.
> 4. Else → execute Bar 5 time-stop exit at the next executable price.

The "unconditional exit" applies only to positions still open at Bar 5 close — the bar 5 decision is an output, not an override.

**Example:**
- Position still open at Bar 5 close, no hard stop, no target hit, no setup invalidation → emit exit order with reason `BAR_5_TIME_STOP`.
- Position hit hard stop during Bar 5 → the hard-stop exit was already recorded by the execution layer; the Bar 5 decision is a no-op (`HOLD` semantically, but the position is already closed).

**Tests:**
- `bar-state-machine.test.ts`:
  - Bar 5 close, position still open, no prior exit → `EXIT` with reason `BAR_5_TIME_STOP`.
  - Bar 5 close, hard stop already fired before Bar 5 → `HOLD` (no-op; execution layer manages).

---

## R-23 — Section 19.1: Entry execution price semantics

**Source:** v2 §17 (Trade Plan) and §19 (In-Trade State Machine)
**v2 wording:** "Bar 0: trigger bar; entry occurs after Bar 0 closes or at the approved post-trigger execution price."
**Resolution:** Define the entry-execution price precisely:

> **Entry execution:**
> - Entry orders are **submitted at the trigger bar close-time** (i.e., as soon as the trigger candle has been confirmed closed).
> - The order type is `LIMIT` at `entryPrice = triggerClose + 0.05 × ATR14` (small premium to ensure fill, not chase).
> - The order expires after 1 completed bar (5 minutes) if not filled.
> - The filled price becomes `entryFillPrice` for all R-multiples calculations (stop, target, MFE, MAE).
> - If filled above the planned `entryPrice`, the position size is **not** adjusted — the planned quantity is filled at the actual fill price, and the realized risk is whatever the fill produces.

**Example:**
- Trigger bar closes at $8.47. ATR14 = $0.08.
- Limit price = $8.47 + 0.05 × $0.08 = $8.474 ≈ $8.47.
- Order submitted at 09:35:01, fills at 09:35:08 at $8.50.
- `entryFillPrice = $8.50`, planned stop = $8.35, planned risk per share = $0.15 (not $0.12).
- Position size = `$15 / $0.15 ≈ 100 shares` (or whatever the risk engine computes).
- MFE / MAE / target calculations all use `entryFillPrice = $8.50`.

**Tests:**
- `trade-planning-v2.test.ts`: order fills above planned price → realized risk = planned quantity × (fillPrice − stopPrice), not planned quantity × (plannedPrice − stopPrice).

---

## R-24 — Section 19.4: Extension sequence semantics

**Source:** v2 §19.4 (Extension bars)
**v2 wording:** "Re-evaluate the continuation gate ... extend one more bar ... maximum total window: 5 completed post-entry bars."
**Resolution:** Confirm the extension mechanics:
- Extension bars are evaluated **at the bar's close** (not at any earlier time).
- An extension is **exactly one bar at a time** — never more than one bar per evaluation cycle.
- The maximum extension count is `2` (so total bars = 3 base + 2 extensions = 5).
- Once the extension budget is exhausted, the Bar 5 exit fires (per R-22 above).
- If the continuation gate fails at any extension boundary → exit at next executable price.

**Example:**
- Bar 3 close → continuation gate passes → extend by 1 bar (Bar 4).
- Bar 4 close → continuation gate passes → extend by 1 bar (Bar 5).
- Bar 5 close → exit regardless of continuation gate.
- Total elapsed time: 5 × 5 minutes = 25 minutes post-entry.

**Tests:**
- `bar-state-machine.test.ts`:
  - Bar 3 passes → `EXTEND(1)`, `newDeadlineMs = currentBarTime + 5min`.
  - Bar 4 passes → `EXTEND(1)`, `extensionsUsed = 2`.
  - Bar 5 close → `EXIT(BAR_5_TIME_STOP)` regardless of continuation gate.

---

## R-25 — Section 22.1: Regime proxy default

**Source:** v2 §22.1 (Regime inputs)
**v2 wording:** "Strategy v2 uses a configured broad-market proxy for TSX risk conditions." The doc doesn't specify which proxy.
**Resolution:** Define the default proxy and override:

> **Default broad-market proxy:** `XIU.TO` (iShares S&P/TSX 60 Index ETF)
> **Backup proxy (rank 2):** `^GSPTSE` (S&P/TSX Composite Index) — only if `XIU.TO` data is unavailable.
> **Backup proxy (rank 3):** `CL.FUT` (Crude Oil futures) — energy-sector context for energy-heavy days.

The proxy is read at the **start of each session** for the regime classification. Once classified, the regime can change intraday (re-classified every 30 minutes on a sliding window).

**Example:**
- 07:45 ET: regime classifier loads XIU.TO 5-min bars for the day so far (15 bars).
- Classifies SUPPORTIVE.
- At 11:00 ET (4 hours later): re-classifies with 60 bars of context → still SUPPORTIVE.
- At 13:30 ET: XIU.TO has dropped below opening-range low AND below VWAP AND below EMA20 → re-classifies as HOSTILE.
- All new entries blocked until XIU.TO re-classifies above.

**Tests:**
- `market-regime.test.ts`: classify with 60 bars of XIU.TO data → returns regime.
- Re-classification after sufficient new bars → regime can change without restart.

---

## R-26 — Section 17: Setup-state machine transitions

**Source:** v2 §24 (Watch vs Trigger from earlier doc) — implied by strategy flow
**v2 wording:** The state machine (WATCHING → TRIGGERED → INVALIDATED) is described in v1 but not v2. v2 references it implicitly in §17.
**Resolution:** Define the state machine explicitly for v2:

> **Setup states:**
> - `WATCHING`: candidate identified; setup preconditions met but trigger has not yet fired. No trade plan.
> - `TRIGGERED`: trigger candle has closed meeting setup conditions. Trade plan created and persisted. Order may or may not be filled.
> - `ENTRY_FILLED`: order filled; position now open. Trade plan transitions to a `TradeEpisode` record.
> - `INVALIDATED`: trigger completed but quality gates failed OR regime flipped OR cooldown active. Plan auto-cancelled, signal archived.
> - `EXPIRED`: entry order did not fill before `entryExpiryAt`. Plan auto-cancelled, signal archived.
> - `EXITED`: position closed (any reason). Trade episode finalized, journal closed.

**Transitions:**
- `WATCHING` → `TRIGGERED` (trigger candle closes meeting conditions)
- `TRIGGERED` → `ENTRY_FILLED` (order fills)
- `TRIGGERED` → `INVALIDATED` (quality gate fails, regime flips hostile, lock activates, etc.)
- `TRIGGERED` → `EXPIRED` (entry order doesn't fill within `entryExpiryAt`)
- `ENTRY_FILLED` → `EXITED` (any exit reason)

**Example:**
- 09:35 ET: VWAP reclaim triggered for BTE.TO → state = `TRIGGERED`.
- 09:35:30 ET: limit order filled → state = `ENTRY_FILLED`.
- 09:50 ET: Bar 3 close → continuation gate fails → state = `EXITED`, reason `BAR_3_CONTINUATION_FAILED`.

**Tests:**
- `setup-state-machine.test.ts` (new):
  - WATCHING → TRIGGERED on trigger candle close.
  - TRIGGERED → INVALIDATED on quality gate failure.
  - TRIGGERED → EXPIRED on timeout.
  - ENTRY_FILLED → EXITED on any exit reason.

---

## R-27 — Section 17: Plan immutability enforcement

**Source:** v2 §17 "No exit model may be selected or changed after entry merely because the trade is winning or losing."
**Resolution:** Enforce plan immutability at the database layer:

> **Immutability rules:**
> - All fields of `TradePlanRecord` are immutable once persisted (no `UPDATE` operations allowed; corrections must use a separate `TradePlanCorrection` audit table).
> - The `exitModel` field is set at plan creation time and never changes.
> - The `barStateMachineConfig` field is a snapshot from the profile at plan creation time.
> - The `invalidationLevel` field is set at plan creation time and never changes.
> - For audit, a `TradePlanChangeLog` table records any attempted modifications (which should all be rejected by application logic).

**Example:**
- Trade plan created at 09:35:30 ET with `exitModel = "FIXED_2R"`, `invalidationLevel = $8.36`, `triggerLevel = $8.50`.
- At 10:00 ET, the runner attempts to update `exitModel = "PARTIAL_RUNNER"` (operator error) → REJECTED with error `PLAN_FIELD_IMMUTABLE`.
- The attempt is logged to `TradePlanChangeLog`.

**Tests:**
- `trade-planning-v2.test.ts`: any attempt to mutate plan fields after persistence → throws error.

---

## R-28 — Section 27.1: Rejected-trigger journal field semantics

**Source:** v2 §27.2 (Rejected-trigger journal)
**v2 wording:** Lists fields for rejected triggers but does not specify outcome fields.
**Resolution:** Extend the rejected-trigger schema with post-hoc outcome fields:

> **RejectedTrigger fields (per Phase 8):**
> - Identity: `id`, `accountId`, `strategyVersionId`, `symbol`, `setup`, `triggerTime`, `barTime`
> - Quality: `score`, `reasonCodes`, `failedThresholds`
> - Outcome (populated post-hoc by Phase 8's populator):
>   - `outcome1RReached`: bool — did price reach +1R within 3 bars after trigger?
>   - `outcome2RReached`: bool — did price reach +2R within 3 bars after trigger?
>   - `outcome1RAchievedAt`: timestamp of the +1R touch (if any)
>   - `outcome2RAchievedAt`: timestamp of the +2R touch (if any)
>   - `outcomeFinalCloseR`: number — final R-multiple of price 30 min post-trigger
>   - `outcomeProfitFactor`: number — realized profit factor of the cohort for this rejection reason

**Example:**
- Trade plan rejected at 09:35 ET because score was 70 in NEUTRAL regime (required 80).
- 30 minutes later: price moved from $8.50 to $8.65 (+1.8R). `outcome1RReached = true`, `outcome2RReached = false`, `outcomeFinalCloseR = 1.8`.
- The cohort analysis shows this rejection type had a 65% rate of +1R within 3 bars → indicates the gate is too strict; calibration considered.

---

## R-29 — Phase 0 Exit Criteria

This addendum is complete when:

1. **All 28 items above** have a numeric or deterministic rule with a worked example.
2. **No v2 phrase is left ambiguous** in any way that affects testability or implementation.
3. **All user questions** in the implementation plan §10 are answered or marked as defaults.

If any item above is still ambiguous after this addendum, escalate to the user for explicit clarification.

---

## R-30 — Cross-references

- **Risk evaluation rule priority (§2):** R-01 above + §22.3 regime rule (R-10)
- **Bar state machine (§19):** R-02, R-07, R-14, R-22, R-23, R-24
- **Setup definitions (§12–§17):** R-03, R-04, R-05, R-06
- **Plan immutability (§17):** R-27, R-21
- **Trade journal (§27):** R-11, R-21, R-28
- **Backtest requirements (§26):** R-12, R-13
- **Risk gates (§3 + §9):** R-09, R-15, R-17, R-20
- **Market regime (§22):** R-08, R-10, R-25

---

**End of Phase 0 addendum.**