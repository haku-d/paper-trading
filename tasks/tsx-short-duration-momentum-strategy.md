# TSX Short-Duration Momentum Strategy

## 1. Strategy Objective

**Market:** TSX  
**Direction:** Long only initially  
**Decision timeframe:** 5-minute candles  
**Typical holding period:** 2–3 completed candles after entry  
**Expected holding time:** approximately 10–20 minutes  
**Main objective:** Capture the first clean momentum expansion after confirmation.

### Core Philosophy

> Scan many → shortlist few → wait for trigger → trade 1–3 → exit quickly.

This strategy is designed around **quality over quantity**.

Acceptable daily outcomes:

- 0 trades = acceptable
- 1 excellent trade = good
- 2–3 excellent trades = ideal
- Many mediocre trades = bad

---

## 2. Account Framework

**Starting equity:** $5,000 CAD

### Maximum Exposure Per Position

Target range:

- $1,000–$1,500 per position

### Maximum Simultaneous Positions

- Preferred initially: 2
- Hard maximum: 3

### Daily Hard Loss Limit

- Maximum daily loss: **$100**
- Once realized daily P&L reaches approximately **-$100**, no new positions should be opened.

---

## 3. Risk Per Trade

Do not define risk from a fixed capital allocation.

Risk should be based on:

> Entry price − structural stop

### Initial Risk Target

- Normal trade: $10–$15 planned loss
- A+ setup: up to $15–$20 planned loss
- Recommended starting cap: **$15 risk per trade**

Example:

- Entry: $8.47
- Stop: $8.35
- Risk per share: $0.12
- Risk budget: $15
- Quantity: $15 ÷ $0.12 ≈ 125 shares
- Capital used: 125 × $8.47 ≈ $1,059

The chart determines the position size.

---

## 4. Stock Universe

### Price

Preferred range:

- $3–$30 CAD

Avoid very cheap penny stocks.

### Liquidity

Minimum:

- ADV20 ≥ 300,000 shares
- Median daily dollar volume ≥ $2M

### Exchange

- TSX
- CAD-denominated
- Common shares/equities
- Long-only initially

### Spread

Preferred:

- ≤ 10 bps

Acceptable:

- 10–20 bps

Avoid:

- >25–30 bps

For a short-duration strategy, spread matters significantly because the target move may only be 1–2%.

---

## 5. Volatility Filter

Use 5-minute ATR14 relative to current price.

### Formula

ATR% = ATR14 / Current Price × 100

### Starting Thresholds

- Minimum ATR%: 0.35%
- Preferred ATR%: 0.50%–1.50%
- >2%: additional caution

Example:

- Price: $10
- 5-minute ATR14: $0.08
- ATR%: 0.8%

That is suitable for a 2–3 candle momentum strategy.

---

## 6. Relative Volume Filter

Relative volume should be one of the strongest ranking inputs.

### Starting Thresholds

- Minimum RVOL: 1.2
- Preferred RVOL: ≥1.5
- Strong RVOL: ≥2.0

Example:

- Normal 5-minute volume: 100,000
- Current 5-minute volume: 220,000
- RVOL: 2.2

This indicates unusually strong participation.

---

## 7. Intraday Movement Filter

The stock should be active today, not only historically volatile.

### Initial Rules

- Minimum session move: approximately +0.5%
- Preferred momentum range: +1% to +5%

Do not automatically buy stocks with very large moves such as +10%.

The more important factors are:

- Position relative to VWAP
- Resistance structure
- Volume confirmation
- Whether the stock is extended

---

## 8. Market Structure Requirement

Every trade should have at least one clear reference level:

- Opening-range high
- Previous-day high
- Intraday resistance
- Consolidation high
- VWAP
- EMA20 pullback
- Breakout level

If no clear structure exists:

**No trade.**

High volatility without structure is noise.

---

## 9. Momentum Opportunity Score

Use a 100-point candidate ranking system.

### Volatility — 20 points

Evaluate whether ATR% is appropriate for short-duration momentum.

### Relative Volume — 20 points

Higher RVOL receives more points.

### Trend — 15 points

Positive inputs:

- Price > VWAP
- Price > EMA20
- EMA20 > EMA50

### Structure — 20 points

Evaluate:

- Resistance quality
- Opening-range level
- Previous-day high
- Consolidation structure

### Trigger Quality — 15 points

Evaluate:

- Strong candle close
- Volume expansion
- Limited upper wick
- Clean level break

### Execution Quality — 10 points

Evaluate:

- Spread
- Liquidity
- Slippage risk

### Score Bands

- 85+ = A+
- 75–84 = A
- 65–74 = Watch
- <65 = Ignore

---

# 10. Primary Setup #1 — Breakout Momentum

## Preconditions

Preferred conditions:

- Price above VWAP
- EMA20 > EMA50
- RVOL ≥1.5
- ATR% ≥0.35%
- Price approaching clearly defined resistance

Example:

- Resistance: $8.40
- Price progression: $8.28 → $8.32 → $8.36 → $8.39
- Volume increasing

---

## Trigger Candle

The 5-minute candle must **close above resistance**.

Do not enter only because price briefly traded above resistance.

Example:

- Resistance: $8.40
- Open: $8.36
- High: $8.49
- Low: $8.35
- Close: $8.47

This is a valid breakout-style candle.

---

## Weak Breakout Conditions

Reject or downgrade a breakout when:

- Large upper wick appears
- Trigger candle is excessively extended
- Breakout volume is weak
- Entry is too far above the breakout level
- Nearby resistance leaves insufficient headroom

Example of poor breakout:

- Resistance: $8.40
- High: $8.60
- Close: $8.42

This suggests significant selling pressure.

---

## Entry

Preferred entry:

- After the trigger candle closes
- Near the trigger close
- Or on a small controlled pullback

Example:

- Resistance: $8.40
- Trigger close: $8.47
- Entry zone: $8.45–$8.49

Do not chase if price moves too far from the structural level.

---

## Stop

Use a structural stop.

Example:

- Resistance: $8.40
- Entry: $8.47
- Stop: $8.35
- Risk/share: $0.12

Do not use a fixed 1% stop on every stock.

---

## Initial Target

Test:

- Minimum target: 1.5R
- Preferred target: 2R

Example:

- Entry: $8.47
- Stop: $8.35
- Risk: $0.12

1.5R target:

- $8.65

2R target:

- $8.71

---

# 11. Candle-by-Candle Trade Management

## Candle 1

Question:

> Did continuation appear immediately?

Positive signs:

- Higher high
- Higher low
- Green close
- Price holding above breakout
- Constructive volume

If yes:

**HOLD**

### Candle 1 Failure

Example:

- Entry: $8.47
- High: $8.50
- Low: $8.36
- Close: $8.39

The breakout has failed quickly.

Consider exiting early instead of waiting for the full stop.

---

## Candle 2

Ideal progression:

- Trigger: $8.47
- Candle 1: $8.55
- Candle 2: $8.64

Possible management:

- Take partial profit around 1R–1.5R
- Tighten stop

---

## Candle 3

Candle 3 is the default decision point.

### If Target Reached

**EXIT**

### If Momentum Is Still Strong

Allow continuation.

### If Price Is Stagnant

**EXIT**

### If Momentum Is Weakening

**EXIT**

After three candles, the trade must justify more time.

---

# 12. Time Stop

Momentum trades are expected to move quickly.

Example:

- Entry: $8.47
- Candle 1 close: $8.48
- Candle 2 close: $8.49
- Candle 3 close: $8.46

Even if the structural stop remains at $8.35, the original momentum thesis has failed.

Exit around breakeven or with a small loss.

Not every trade should end at either full target or full stop.

---

# 13. Continuation Extension

Allow one limited extension when momentum remains exceptional.

### Extension Requirements

Possible requirements:

- Price remains above VWAP
- Price remains above breakout level
- No bearish reversal
- Latest low remains structurally constructive
- Volume remains healthy
- Trade is already profitable
- Additional target headroom exists

### Extension Length

- Add 1–2 additional bars
- Maximum total holding window: approximately 5 bars

This prevents a 10-minute momentum trade from turning into a multi-hour hope trade.

---

# 14. Setup #2 — Breakout Retest

This may be one of the strongest setups for a smaller account.

Example:

- Resistance: $12.00
- Breakout: $12.00 → $12.18
- Pullback: $12.18 → $12.05
- Next candle low: $12.02
- Next candle close: $12.13

The old resistance is acting as support.

### Entry

Approximately:

- $12.10–$12.14

### Stop

Below the retest structure:

- Around $12.00 or slightly below, depending on ATR and candle structure

This often provides better reward/risk than chasing the original breakout.

---

# 15. Setup #3 — VWAP Reclaim

Useful when a strong stock temporarily loses VWAP and then recovers it.

Example:

- Price earlier: $15.20
- VWAP: $15.00
- Pullback: $14.90
- Recovery: $14.95 → $15.03 → $15.08

### Trigger

A bullish 5-minute candle closes above VWAP.

### Entry

Approximately:

- $15.05–$15.10

### Stop

Below:

- Reclaim candle structure
- Or VWAP support structure

---

# 16. Setup #4 — Pullback in Trend

Preferred conditions:

- EMA20 > EMA50
- Price generally above VWAP
- Strong earlier momentum
- Controlled pullback toward EMA20
- Pullback volume contracts
- Bullish confirmation candle appears

Enter after confirmation.

This often offers a safer entry than chasing extended momentum.

---

# 17. Setup #5 — Compression Breakout

Look for:

- Tight 3–8 candle range
- Declining volatility
- Price remaining above VWAP
- Clear compression high
- Volume expansion during breakout

Rank initially below Breakout Retest and VWAP Reclaim until enough data is collected.

---

# 18. Setup Priority

## Tier 1

1. Breakout Retest
2. VWAP Reclaim

## Tier 2

3. Clean Breakout
4. Pullback in Trend

## Tier 3

5. Compression Breakout

Retests and reclaims may provide better confirmation and tighter structural stops than immediate breakout entries.

---

# 19. Market Context Filter

Eventually classify the broader market as:

- Supportive
- Neutral
- Hostile

Possible inputs:

- TSX index direction
- S&P 500 / Nasdaq direction
- Oil for energy names
- Gold for miners
- Sector ETF/index
- US 10-year yield when relevant

### Adaptive Quality Threshold

Example:

- Normal market: minimum score 75
- Hostile market: minimum score 85

Do not require every macro input to be bullish.

The goal is to adjust selectivity.

---

# 20. Sector Concentration

Do not treat highly correlated names as independent trades.

Example:

- CNQ
- CVE
- BTE
- WCP
- ATH

These may all effectively represent the same energy trade.

Recommended:

- Maximum 1–2 highly correlated sector positions simultaneously

---

# 21. No-Trade Conditions

Reject trades when:

- Spread is too wide
- RVOL is too low
- ATR% is too small
- ATR% is excessively large without control
- Price is below VWAP without a valid reclaim
- No clear support/resistance exists
- Entry requires chasing
- Nearby resistance blocks the target
- Volume does not confirm the move
- Market data is stale
- The symbol already has an open trade
- Another active plan exists
- Signal cooldown is active
- Reward/risk is insufficient
- Structural stop is invalid

---

# 22. Daily Workflow

## 7:15–7:30 Calgary Time

Build the universe.

Rank by:

- Volume
- Gap
- News
- ATR%
- Liquidity

## 7:30–7:45

Avoid aggressive entries in the first few minutes.

Build:

- Opening range
- VWAP
- Initial direction
- Volume profile

## Around 7:40 Onward

Run the scanner continuously using **completed 5-minute candles**.

---

# 23. Scanner Output Format

Example:

## BTE.TO

**Momentum Score:** 87  
**ATR%:** 0.72%  
**RVOL:** 2.1  
**Price > VWAP:** Yes  
**EMA20 > EMA50:** Yes  
**Nearest Resistance:** $7.18  

**Setup:** Breakout Retest  
**State:** WATCH  

**Trigger:** Close above $7.18 after retest  
**Entry Zone:** $7.19–$7.23  
**Stop:** $7.10  
**Target:** $7.40  
**Reward/Risk:** 2.0R

Only after the setup actually triggers should the state change to:

**ENTRY READY**

---

# 24. Watch vs Trigger

The scanner identifies:

> Interesting stocks

The setup engine identifies:

> Tradeable moments

A high Momentum Score alone should never create an entry.

Use three setup states:

- WATCHING
- TRIGGERED
- INVALIDATED

---

# 25. Profit-Taking Models

## Model A — Simple

Exit the full position at:

- 2R
- Or time stop

This is recommended for initial backtesting because the statistics are easier to interpret.

## Model B — Active

At +1R:

- Sell 50%
- Move stop toward breakeven
- Let the remaining 50% attempt 2R

Test only after Model A has enough data.

---

# 26. Daily Stop Rules

### Hard Daily Loss

- -$100

### Consecutive Losses

After 3 consecutive losses:

- Pause new entries
- Or end the trading session

Three sequential failures may indicate:

- Poor market regime
- Scanner calibration problem
- Low-quality trade selection
- Forced trading

---

# 27. Profit Protection

Do not use a mandatory daily profit target.

Instead, increase selectivity after a strong session.

Example:

- Normal threshold: 75
- If daily P&L > +$50: require score ≥85 for new trades

This protects a strong day without completely blocking exceptional opportunities.

---

# 28. Proposed Strategy v1 Configuration

```text
ACCOUNT
Starting equity:         $5,000
Daily max loss:          $100
Max concurrent trades:   2
Max positions:            3
Risk/trade:               $15
Max exposure/trade:       ~$1,500

TIMEFRAME
Decision interval:        5 minutes
Base holding window:      3 bars
Maximum extension:        2 bars
Typical hold:             10–25 minutes

UNIVERSE
Price:                    $3–$30
ADV20:                    >= 300k
Median dollar volume:     >= $2M
Exchange:                 TSX
Direction:                Long

MOMENTUM
ATR%:                     >= 0.35%
Preferred ATR%:           0.50–1.50%
RVOL:                     >= 1.2
Preferred RVOL:           >= 1.5
Session movement:         >= +0.5%
Price above VWAP:         Required for most setups

EXECUTION
Preferred spread:         <= 20 bps
No chase:                 ATR-relative
Minimum R:R:              1.5 initially
Preferred R:R:            2.0

QUALITY
Minimum score:            75
A+ setup:                 >= 85

SETUPS
1. Breakout Retest
2. VWAP Reclaim
3. Breakout
4. Pullback in Trend
5. Compression Break
```

These thresholds are **test hypotheses**, not proven optimal values.

---

# 29. Backtest by Setup

Do not combine every setup into one performance number initially.

Track each separately.

Example:

| Setup | Trades | Win Rate | Avg Win | Avg Loss | Profit Factor |
|---|---:|---:|---:|---:|---:|
| Breakout | 120 | 41% | 1.8R | -1.0R | 1.25 |
| Retest | 86 | 55% | 1.7R | -0.9R | 2.05 |
| VWAP Reclaim | 101 | 52% | 1.6R | -0.8R | 1.82 |
| Pullback | 75 | 47% | 1.4R | -0.8R | 1.41 |

Use the data to determine which setups deserve more capital or attention.

---

# 30. Minimum Backtest Requirements

### Minimum Diagnostic Sample

- 30 closed trades

### Better Sample

- 100+ trades per setup

Model realistic:

- Spread
- Slippage
- Commissions
- Partial fills if relevant
- Entry delay
- Completed-bar logic

---

# 31. Success Metrics

Do not evaluate only total P&L.

Track:

- Expectancy
- Profit factor
- Maximum drawdown
- Win rate
- Average winner in R
- Average loser in R
- Average holding bars
- Maximum Adverse Excursion (MAE)
- Maximum Favorable Excursion (MFE)
- % of trades reaching 1R within 3 bars
- % of trades reaching 2R within 3 bars
- % exited by time stop
- % invalidated on first candle
- Performance by setup
- Performance by time of day
- Performance by sector
- Performance by market regime

The 1R and 2R within three bars metrics are especially important for validating whether the strategy matches its intended short holding period.

---

# 32. Strategy Pipeline

```text
TSX UNIVERSE
       ↓
MANDATE FILTER
Price / liquidity / TSX / CAD
       ↓
VOLATILITY FILTER
ATR% / session movement
       ↓
MOMENTUM FILTER
RVOL / VWAP / EMA trend / volume
       ↓
TOP 5–10 WATCHLIST
       ↓
SETUP DETECTION
Breakout / Retest / VWAP Reclaim / Pullback
       ↓
WATCHING
       ↓
TRIGGER CANDLE CLOSES
       ↓
QUALITY GATE
Spread / chase / headroom / R:R
       ↓
RISK ENGINE
Position size based on structural stop
       ↓
ENTRY
       ↓
3-BAR OBSERVATION WINDOW
       ↓
TARGET / FAILURE / CONTINUATION
       ↓
EXIT OR EXTEND 1–2 BARS
       ↓
FINAL EXIT
```

---

# 33. Development Priorities

The current system already has much of the setup logic needed.

The main strategy-specific additions should be:

1. ATR% filtering and ranking
2. Stronger RVOL weighting
3. Momentum Opportunity Score
4. Top-candidate ranking
5. Three-bar time stop
6. Limited continuation extension
7. Setup-specific statistics
8. MAE/MFE tracking
9. 1R/2R-within-three-bars metrics
10. Market-regime classification
11. Sector correlation controls
12. Paper-trading and replay validation before live deployment

---

# 34. Final Strategy Principle

> Scan many. Watch few. Trade very few. Exit quickly.

The strategy should never force trades simply because capital is available.

The objective is to consistently capture **high-quality, short-duration momentum expansion** while keeping risk small and measurable.
