# TSX Short-Duration Momentum Strategy v2

## 1. Purpose and Strategy Contract

**Market:** TSX common equities, CAD-denominated  
**Direction:** Long only in v1/v2  
**Decision interval:** 5-minute completed candles  
**Base observation window:** 3 completed candles after entry  
**Maximum extension:** 2 additional completed candles  
**Maximum normal holding window:** 5 completed candles after entry  
**Overnight positions:** Not allowed  
**Primary objective:** Capture short-duration momentum expansion after a validated setup trigger while controlling downside through structural stops, time stops, and session-level risk gates.

### Core principle

> Scan many → qualify few → trigger selectively → define the complete trade plan before entry → manage mechanically → exit quickly.

The system does **not** have a daily profit target and does **not** require a minimum number of trades.

---

## 2. Rule Priority

When multiple rules are true at the same time, the strategy uses this priority order:

1. **Market/data safety gate**
2. **Hard stop / protective stop**
3. **Daily/session risk lock**
4. **Setup invalidation exit**
5. **Profit target / selected exit model**
6. **Time-stop rule**
7. **Continuation extension rule**

A lower-priority rule can never override a higher-priority rule.

---

## 3. Account and Session Risk Framework

**Starting equity:** $5,000 CAD  
**Initial planned risk per trade:** $15  
**Maximum daily realized loss:** $100  
**Maximum simultaneous positions:** 2 initially  
**Hard maximum open positions:** 3  
**Maximum planned gross exposure per trade:** $1,500, subject to risk sizing and liquidity caps

### 3.1 Position sizing

Position size is determined by structural risk, not by equal capital allocation.

**Risk per share = Entry price − Stop price**

**Approved quantity = floor(Trade risk budget ÷ Risk per share)**

Then reduce quantity if required by:

- Available cash
- Gross exposure cap
- Symbol exposure cap
- Sector exposure cap
- Intraday liquidity cap
- Broker/order constraints

### 3.2 Daily hard-loss rule

If realized daily P&L reaches **-$100 or worse**:

- Block all new entries immediately.
- Cancel unfilled entry orders.
- Existing positions remain governed by their protective stops and exit plans; do not widen stops to avoid realizing the daily loss.
- The lock resets at the next trading session.

### 3.3 Consecutive-loss rule

After **3 consecutive closed losing trades** in the same session:

- Block all new entries for the remainder of that session.
- This rule applies even if realized P&L has not reached -$100.

### 3.4 Conflict resolution

The daily hard-loss rule and consecutive-loss rule do not compete. They are independent session locks.

**Whichever triggers first blocks new trading.**

---

## 4. Stock Universe

### 4.1 Hard universe requirements

A symbol must satisfy all of the following before it can enter the intraday candidate pool:

- TSX-listed common equity
- CAD-denominated
- Long trade permitted
- Price between **$3 and $30 CAD**
- At least 20 completed daily bars available
- ADV20 at least **300,000 shares**
- Median 20-day dollar volume at least **$2,000,000 CAD**
- No active trading halt
- Reliable current bid/ask and quote timestamps
- Price history adjusted or verified for relevant corporate actions

These are **hard floors**, not ranking preferences.

### 4.2 Preferred liquidity

Candidates rank higher when they materially exceed the hard floors. Preferred characteristics include:

- ADV20 ≥ 750,000 shares
- Median 20-day dollar volume ≥ $5M
- Tight current spread
- Strong current-session participation

Preferred thresholds affect ranking, not basic eligibility.

### 4.3 Intraday execution liquidity gate

Before entry:

- Current spread must be **≤20 bps**.
- Planned order notional should be **≤1% of the most recent completed 5-minute bar dollar volume**.
- If this cannot be satisfied, reduce quantity or reject the trade.

This separates **universe liquidity** from **execution liquidity** and prevents the two thresholds from being mixed.

---

## 5. Gap and Overnight-Risk Policy

### 5.1 Gap calculation

**Gap % = (Today open − Prior regular-session close) ÷ Prior close × 100**

Gap direction is context, not an automatic long/short signal.

### 5.2 Gap bands

- **|Gap| < 3%:** normal treatment
- **3% ≤ |Gap| ≤ 8%:** elevated-risk treatment; candidate can trade only if all normal hard gates pass and the setup is not being chased
- **|Gap| > 8%:** excluded from Strategy v2 until separately validated by backtest

A gap-down stock can still qualify for a long trade if a valid VWAP reclaim, breakout, or other approved long setup subsequently triggers.

### 5.3 Overnight holdings

Strategy v2 is intraday only.

- No position may intentionally remain open overnight.
- New entries must stop early enough to permit the full base observation window before the end-of-day liquidation deadline.
- Any remaining strategy position must be flattened before the regular TSX close.
- The exact entry cutoff and forced-liquidation time must be configured in the trading profile and tested with the exchange calendar.

---

## 6. Corporate Actions and Short/Borrow Handling

### 6.1 Short availability

Strategy v2 is **long only**.

Therefore:

- Borrow availability is not used for normal strategy eligibility.
- Any generated short plan is rejected as invalid.
- A future short strategy must add locate/borrow availability, borrow cost, short-sale restrictions, and buy-in risk before activation.

### 6.2 Corporate actions

Reject or quarantine a symbol when a recent or pending corporate action makes historical price/volume features unreliable, including:

- Stock split or consolidation
- Major special distribution
- Symbol/exchange change
- Merger consideration event
- Trading halt/resumption with discontinuous pricing

The symbol may return only after adjusted historical bars and reference levels are verified.

---

## 7. Volatility Filter

Use 5-minute ATR14 relative to current price.

**ATR% = ATR14 ÷ Current price × 100**

### Hard/working thresholds

- Minimum ATR%: **0.35%**
- Preferred operating range: **0.50%–1.50%**
- ATR% >2.00%: not automatically rejected, but cannot receive full volatility-score points and requires normal spread/liquidity/chase gates to pass

These values are research hypotheses and must be validated by replay.

---

## 8. Relative Volume and Session Activity

### 8.1 RVOL

Working thresholds:

- Minimum RVOL: **1.20**
- Preferred RVOL: **≥1.50**
- Strong RVOL: **≥2.00**

### 8.2 Session movement

For normal momentum qualification, preferred open-to-current session change is at least **+0.50%**.

Exception:

- A stock that began with a negative gap may qualify if an approved recovery setup such as VWAP reclaim subsequently triggers.

Do not use previous-close change as a substitute for actual in-session momentum.

---

## 9. Universal No-Trade Gates

These conditions apply to **every setup** and are intentionally separated from setup-specific rules.

Reject a new trade if any of the following is true:

- Required market data is stale, missing, unordered, or contradictory
- Market/session entry window is closed
- Symbol fails the hard universe mandate
- Trading halt is active
- Corporate-action adjustment is unresolved
- Current spread >20 bps
- Intraday liquidity cap cannot support at least one valid risk-sized share quantity
- ATR14 is unavailable
- ATR% <0.35%
- Entry would exceed the configured ATR chase limit
- Structural stop is invalid or non-positive
- Planned reward/risk is below the strategy minimum for the selected exit model
- Nearest meaningful resistance does not provide enough headroom for the selected target model
- An open position already exists in the same symbol
- An active entry/plan already exists in the same symbol
- Signal cooldown is active
- Daily loss lock is active
- Consecutive-loss lock is active
- Maximum position, gross exposure, symbol exposure, sector exposure, or liquidity limits would be exceeded

### Important distinction

Rules such as **price above VWAP**, **EMA alignment**, or **specific resistance behavior** are **setup-specific**, not universal no-trade gates. This prevents VWAP Reclaim from conflicting with a rule that would otherwise reject every stock trading below VWAP before reclaiming it.

---

## 10. Momentum Opportunity Score

The score ranks already-eligible candidates. It does **not** override hard gates.

Total: **100 points**.

### 10.1 Volatility — 20 points

Based on 5-minute ATR%:

- <0.35%: ineligible
- 0.35–0.49%: 8 points
- 0.50–0.74%: 14 points
- 0.75–1.50%: 20 points
- 1.51–2.00%: 14 points
- >2.00%: 8 points

### 10.2 Relative volume — 20 points

- <1.20: 0 points
- 1.20–1.49: 8 points
- 1.50–1.99: 14 points
- 2.00–2.99: 18 points
- ≥3.00: 20 points

### 10.3 Trend alignment — 15 points

- Price > VWAP: 5
- Price > EMA20: 5
- EMA20 > EMA50: 5

For VWAP Reclaim, the trigger candle closing above VWAP satisfies the VWAP component.

### 10.4 Structure quality — 20 points

Award 5 points for each validated condition, up to 20:

- Clear nearby trigger/reference level exists
- Trigger level has been respected/tested by prior completed bars
- Structural stop can be placed without violating ATR stop-distance limits
- Target has sufficient resistance headroom

### 10.5 Trigger quality — 15 points

Award 5 points for each:

- Trigger candle closes in the upper 35% of its range
- Trigger candle is bullish and closes beyond the required setup level
- Trigger candle volume is greater than the immediately prior completed bar

### 10.6 Execution quality — 10 points

Spread:

- ≤10 bps: 5 points
- 10–15 bps: 3 points
- 15–20 bps: 1 point
- >20 bps: ineligible

Intraday liquidity:

- Planned notional ≤0.5% of latest 5-minute bar dollar volume: 5 points
- >0.5% and ≤0.75%: 3 points
- >0.75% and ≤1.0%: 1 point
- >1.0%: resize or reject

### 10.7 Score bands

- **85–100:** A+
- **75–84:** A
- **65–74:** Watch only
- **<65:** Ignore

A score of 75+ does not create an entry. A setup must still be **TRIGGERED** and pass all hard gates.

---

## 11. Setup Library

The supported long setups are:

1. Breakout Retest
2. VWAP Reclaim
3. Clean Breakout
4. Pullback in Trend
5. Compression Breakout

These numbers are identifiers, **not permanent performance rankings**.

---

## 12. Setup A — Clean Breakout

### Preconditions

- Price above VWAP
- Prefer EMA20 > EMA50
- RVOL ≥1.50 preferred
- ATR% ≥0.35%
- Clear resistance level exists

### Trigger

A completed 5-minute candle must:

- Close above the resistance level
- Be bullish
- Close in the upper 35% of its range

### Invalidation level

Define before entry as one of:

- Breakout level minus validated structural buffer
- Trigger-candle structural low
- Another precomputed support level consistent with ATR stop limits

The exact level must be stored in the trade plan.

---

## 13. Setup B — Breakout Retest

### Preconditions

- Price previously closed above a validated breakout level
- Subsequent completed candle retests that level within configured ATR tolerance

### Trigger

A completed candle:

- Trades into the retest zone
- Closes back above the breakout level
- Closes bullish

### Invalidation

A completed candle closing below the retest invalidation level is a setup failure unless the hard stop already executed first.

---

## 14. Setup C — VWAP Reclaim

### Preconditions

- Previous completed candle is at or below VWAP
- Stock remains eligible on liquidity, volatility, gap, and market-regime gates

### Trigger

A bullish completed candle closes above VWAP.

### Invalidation

Define before entry as:

- VWAP/reclaim structural low, subject to valid stop distance

A completed candle closing back below the defined reclaim invalidation level is a setup failure.

---

## 15. Setup D — Pullback in Trend

### Preconditions

- EMA20 > EMA50
- Price is in an established intraday uptrend
- Pullback approaches EMA20 within configured ATR tolerance

### Trigger

A bullish completed candle closes back above EMA20 after the pullback.

### Invalidation

A close below the stored pullback structural support/invalidation level fails the setup.

---

## 16. Setup E — Compression Breakout

### Preconditions

- Recent completed bars form a qualifying compressed range
- Price is not excessively extended from VWAP

### Trigger

A completed candle closes above the defined compression high with qualifying trigger quality.

### Invalidation

A completed candle closing back inside/below the stored compression invalidation level fails the setup.

---

## 17. Trade Plan Must Be Complete Before Entry

Every order requires an immutable trade-plan snapshot containing:

- Symbol
- Setup type
- Trigger bar timestamp
- Trigger/reference level
- Entry price or entry zone
- Structural invalidation level
- Hard stop price
- Risk per share
- Approved quantity
- Planned risk amount
- Selected exit model
- Profit target(s)
- Minimum required reward/risk
- Base observation bars
- Maximum extension bars
- Entry-expiry time
- End-of-day forced-exit time
- Candidate score and component scores
- Market-regime state
- Gap %
- ATR%, RVOL, VWAP, EMA20, EMA50
- Spread and intraday-liquidity evidence

No exit model may be selected or changed after entry merely because the trade is winning or losing.

---

## 18. Exit Models

Exactly **one exit model must be selected before entry**.

### Model F — Fixed Target

Use for baseline research and initial deployment.

- Full quantity remains open until one of the following occurs first:
  - Hard stop
  - Setup-failure exit
  - Fixed target
  - Time-stop exit
  - Forced end-of-day exit

**Default fixed target:** 2.0R

A 1.5R target may be tested as a separate strategy version, not chosen discretionarily after entry.

### Model P — Partial + Runner

Use only as a separately tagged experiment after Model F has adequate evidence.

- Exit 50% at +1.0R
- Remaining 50% target: +2.0R
- After the +1R partial is filled, runner stop may move to a predeclared breakeven rule
- Time stop and setup-failure logic still apply to the runner

### Exit-model selection rule

For Strategy v2 baseline:

**All production/paper baseline trades use Model F (Fixed 2R).**

Model P trades must be assigned by explicit experiment configuration before entry. Do not mix models in performance statistics without separate tagging.

---

## 19. In-Trade State Machine

### Definitions

- **Bar 0:** trigger bar; entry occurs after Bar 0 closes or at the approved post-trigger execution price
- **Bar 1:** first completed 5-minute candle after entry
- **Bar 2:** second completed candle after entry
- **Bar 3:** third completed candle after entry

The hard stop is active continuously after entry. Bar-based rules are evaluated only on completed candles.

### 19.1 Bar 1

Exit immediately at the next executable price after Bar 1 closes if **any** of the following is true:

- Bar 1 closes below the stored setup invalidation level
- Bar 1 close is at or below **Entry − 0.50R**
- The setup-specific trigger condition has fully reversed, such as a VWAP reclaim closing back below its stored reclaim invalidation level

Otherwise hold unless the target or hard stop has already executed.

This is the formal **Candle 1 Failure Exit**.

### 19.2 Bar 2

Exit at the next executable price after Bar 2 closes if:

- Setup invalidation occurs, or
- Maximum favorable excursion through Bar 2 is < +0.25R **and** Bar 2 closes at or below entry

Otherwise continue to Bar 3 unless target/hard stop executes.

### 19.3 Bar 3

At the close of Bar 3:

- If the position is already closed: no action
- If continuation gate fails: **time-stop exit**
- If continuation gate passes and extension budget remains: extend exactly **one bar**

There is no discretionary “just hold longer” state.

### 19.4 Extension bars

At the end of each extension bar:

- Re-evaluate the continuation gate
- If it fails: exit
- If it passes and extension budget remains: extend one more bar
- If maximum extension count has been used: exit regardless of continuation signal

Maximum total window:

**3 base bars + 2 extension bars = 5 completed post-entry bars**

---

## 20. Continuation Gate

At Bar 3 or an extension boundary, continuation passes only if **all** required clauses are true:

- Position is profitable: close > entry
- Close remains above the setup's stored trigger/reference level
- Close remains above VWAP for setups that require VWAP support
- Latest completed bar does not close below the prior completed bar's structural low
- No setup-specific invalidation is present
- Remaining resistance headroom is positive and does not make continued holding irrational relative to the remaining target

Optional volume clause may be enabled as a profile parameter after backtest validation.

The gate is binary: **HOLD/EXTEND** or **CLOSE**.

---

## 21. Time-Stop Rules

Time stops are mandatory because the strategy thesis is short-duration momentum.

### Early no-progress time stop

At Bar 2 close, exit when both are true:

- MFE since entry < +0.25R
- Current close ≤ entry

### Base time stop

At Bar 3 close:

- Exit unless the continuation gate passes.

### Maximum time stop

At the close of Bar 5:

- Exit unconditionally if still open, unless a higher-priority hard-stop or target exit already occurred.

### Execution

A time-stop decision is made on the completed-bar close and executed at the next available executable price. Backtests must model the resulting spread/slippage rather than assume the exact closing price.

---

## 22. Market Context Gate

Market context is a **hard eligibility gate**, not a narrative annotation.

Strategy v2 uses a configured broad-market proxy for TSX risk conditions.

### 22.1 Regime inputs

At minimum evaluate the proxy using completed 5-minute data:

- Proxy price relative to VWAP
- Proxy price relative to EMA20
- Proxy EMA20 relative to EMA50
- Proxy position relative to opening-range low/high

### 22.2 Regime classification

**SUPPORTIVE**

- Price > VWAP
- Price > EMA20
- EMA20 ≥ EMA50

**NEUTRAL**

- Not SUPPORTIVE
- Not HOSTILE

**HOSTILE**

Any of:

- Proxy closes below opening-range low with price below VWAP, or
- Price < VWAP and EMA20 < EMA50 with negative current-session momentum

### 22.3 Trading rule by regime

- SUPPORTIVE: candidate score must be ≥75
- NEUTRAL: candidate score must be ≥80
- HOSTILE: **no new long entries** in Strategy v2

Sector context can later be added as a second independent regime layer, but it must not replace the broad-market gate without separate validation.

---

## 23. Entry Timing and End-of-Day Rules

- Decisions use completed 5-minute bars only.
- Do not enter during the configured initial opening-noise window.
- Do not enter so late that three full post-entry bars cannot complete before the configured end-of-day liquidation window.
- Entry orders expire when their trigger context is stale or the next-bar chase limit is exceeded.
- All positions must be flat before the regular session close.

Exact clock times belong in the trading profile/exchange-calendar implementation rather than being hard-coded in this document.

---

## 24. Setup Ranking Must Be Data-Driven

The setup list is not a permanent tier hierarchy.

### Initial research prior

For early research only, the team may expect Breakout Retest and VWAP Reclaim to be promising, but this does not grant them permanent priority.

### Production ranking rule

After each setup has an adequate out-of-sample sample, rank setups using:

1. Net out-of-sample expectancy in R per trade after costs
2. Profit factor
3. Maximum drawdown contribution
4. Sample size and stability across periods
5. Slippage/execution quality

No setup may receive higher priority solely because it was originally labeled Tier 1.

---

## 25. Primary Strategy Metric

The single primary optimization metric is:

> **Net out-of-sample expectancy per qualified trade, measured in R, after spread, slippage, commissions, and modeled execution costs.**

This metric determines whether the strategy has an edge.

### Secondary validation metrics

- Profit factor
- Maximum drawdown
- Win rate
- Average winner in R
- Average loser in R
- Median trade R
- Average holding bars
- MAE
- MFE
- % reaching +1R within 3 bars
- % reaching +2R within 3 bars
- % closed by Bar 1 failure
- % closed by early no-progress rule
- % closed by Bar 3 time stop
- % receiving continuation extension
- Results by setup
- Results by market regime
- Results by gap band
- Results by time of day
- Results by sector

The +1R/+2R-within-three-bars metrics are **diagnostics**, not the primary objective.

---

## 26. Backtest and Replay Requirements

### Minimum diagnostic sample

- At least 30 closed trades before drawing preliminary conclusions

### Preferred sample

- 100+ closed trades per setup/exit-model combination before treating setup-level statistics as stable

### Required cost modeling

Replay must model:

- Bid/ask spread
- Slippage
- Commission/fees where applicable
- Bar-close decision delay
- Next-executable-price behavior for bar-close exits
- No lookahead
- No survivorship bias
- Corporate-action adjustments

### Separate experiment tags

Never combine results across different:

- Exit models
- Strategy versions
- Setup definitions
- Market-regime rules
- Risk configurations

without preserving those dimensions in the analysis.

---

## 27. Daily Trade Journal Requirement

Every triggered trade and every rejected triggered candidate must create an auditable record.

### 27.1 Required fields for executed trades

- Trading date
- Symbol
- Setup type
- Strategy version
- Exit-model version
- Market regime
- Gap band and gap %
- Candidate score + component scores
- Trigger time
- Entry time and fill price
- Stop price
- Initial target(s)
- Quantity
- Planned risk in dollars and R
- Spread at entry
- ATR% and RVOL at entry
- VWAP / EMA20 / EMA50 state
- Trigger/reference level
- Exit time and fill price
- Exit reason code
- Realized P&L dollars
- Realized R
- MAE
- MFE
- Holding bars
- Slippage estimate
- Whether extension was used
- Rule violations, if any

### 27.2 Rejected-trigger journal

For triggered setups that are not traded, record:

- Symbol
- Setup
- Trigger time
- Candidate score
- Rejection reason code(s)
- Relevant failed thresholds

This allows analysis of whether hard gates are filtering good or bad opportunities.

### 27.3 End-of-day review

Produce a daily summary containing:

- Trades taken
- Trades rejected after trigger
- Net P&L
- Net R
- Expectancy-to-date
- Consecutive losses
- Maximum intraday drawdown
- Rule violations
- Performance by setup
- Performance by exit model
- Performance by regime

---

## 28. Baseline Strategy v2 Configuration

```text
ACCOUNT
Starting equity:               $5,000
Risk per trade:                $15
Daily realized-loss lock:      -$100
Consecutive-loss lock:         3 losing trades
Max simultaneous positions:    2
Hard max open positions:       3
Max planned exposure/trade:    $1,500

TIMEFRAME
Decision interval:             5 minutes
Base observation window:       3 post-entry bars
Maximum extensions:            2 x 1 bar
Maximum normal hold:           5 post-entry bars
Overnight positions:           prohibited

UNIVERSE HARD FLOORS
Price:                         $3-$30
ADV20:                         >=300,000 shares
Median 20d dollar volume:      >=$2M
Exchange:                      TSX
Currency:                      CAD
Instrument:                    common equity
Direction:                     long only

MOMENTUM
ATR% hard minimum:             0.35%
Preferred ATR%:                0.50%-1.50%
RVOL hard minimum:             1.20
Preferred RVOL:                >=1.50
Preferred session change:      >=+0.50%

EXECUTION
Maximum spread:                20 bps
Max planned order notional:    1% of latest 5m bar dollar volume
No-chase rule:                 ATR-relative profile limit

QUALITY
Supportive market min score:   75
Neutral market min score:      80
Hostile market:                no new long entries

EXIT
Baseline exit model:           Fixed Target
Fixed target:                  2.0R
Bar 1 failure threshold:       close <= entry - 0.50R OR setup invalidation
Bar 2 no-progress threshold:   MFE < +0.25R AND close <= entry
Bar 3:                         exit unless continuation gate passes
Bar 5:                         mandatory exit

GAPS
|Gap| <3%:                     normal
3%-8%:                         elevated risk; normal gates still required
>8% absolute gap:              excluded in v2
```

All numeric thresholds are versioned research parameters, not universal truths.

---

## 29. Strategy Pipeline

```text
TSX UNIVERSE
      ↓
HARD MANDATE
TSX / CAD / common equity / price / ADV / dollar volume
      ↓
CORPORATE-ACTION + HALT CHECK
      ↓
GAP FILTER
      ↓
MARKET REGIME GATE
      ↓
VOLATILITY + RVOL FILTER
      ↓
MOMENTUM OPPORTUNITY SCORE
      ↓
TOP WATCHLIST
      ↓
SETUP STATE
WATCHING → TRIGGERED → INVALIDATED
      ↓
HARD QUALITY GATES
spread / chase / headroom / data / duplicate / cooldown
      ↓
COMPLETE IMMUTABLE TRADE PLAN
entry / stop / qty / exit model / targets / time rules
      ↓
RISK ENGINE APPROVAL
      ↓
ENTRY
      ↓
HARD STOP ACTIVE CONTINUOUSLY
      ↓
BAR 1 FAILURE CHECK
      ↓
BAR 2 NO-PROGRESS CHECK
      ↓
BAR 3 TIME STOP / CONTINUATION GATE
      ↓
MAX TWO 1-BAR EXTENSIONS
      ↓
MANDATORY EXIT BY BAR 5 OR END OF DAY
      ↓
TRADE JOURNAL + PERFORMANCE ATTRIBUTION
```

---

## 30. Development Priorities

1. Add explicit `exitModel` to the trade plan and persist it before entry.
2. Implement setup-specific `invalidationLevel`.
3. Implement deterministic Bar 1 failure logic.
4. Implement Bar 2 no-progress logic using MFE in R.
5. Implement Bar 3 time stop and one-bar-at-a-time continuation extensions.
6. Enforce a maximum of two extensions.
7. Add market-regime hard gate.
8. Add gap-band classification and >8% exclusion.
9. Add corporate-action/halt gate.
10. Add intraday order-participation liquidity gate.
11. Implement the anchored 100-point Momentum Opportunity Score.
12. Add daily/consecutive-loss session locks with explicit priority.
13. Add mandatory trade/rejection journaling.
14. Compute setup-level out-of-sample expectancy in R after costs.
15. Make setup priority data-driven from validated replay results.

---

## 31. Strategy Principle

> **Quality first. Risk defined before entry. Exit model defined before entry. Momentum must prove itself quickly. No rule may be invented after the trade is open.**

The strategy succeeds only if its **net out-of-sample expectancy in R after realistic execution costs is positive and stable**. Daily P&L, win rate, and fast target-hit percentages are supporting diagnostics rather than the definition of success.
