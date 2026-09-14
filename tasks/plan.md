# Implementation Plan: Rules-Based Trading Engine

## 1. Overview

Build a deterministic, auditable trading engine for the existing paper-trading platform. The engine will move candidates through:

```text
Market Data
  → Point-in-Time Universe
  → Parallel Scanners
  → Technical / Volume / Level / Price-Action Features
  → Setup Classifier
  → Score and Trade Quality Gate
  → Risk Decision and Atomic Risk Reservation
  → Trade Plan
  → Durable Execution
  → Position and Exit Management
  → Journal
  → Strategy Feedback
```

The governing invariant is:

> **Strategy decides whether a trade is attractive. Risk decides whether the account is allowed to take it.**

A strategy may propose an entry, invalidation, target, and score. It must not bypass, weaken, or size around the risk engine. Only an approved `RiskDecision` can create an executable `TradePlan`, and only an unexpired, atomically reserved plan can create orders.

This plan is conservative by design. The first release is paper-only, long-only, intraday, and TSX-only. Live autonomous execution is a later promotion, not an MVP toggle.

## 2. Current Codebase Context

The repository already provides useful foundations:

- Next.js dashboard and authenticated REST APIs under `apps/web/app/api/v1`.
- PostgreSQL and Prisma schema in `apps/web/prisma/schema.prisma`.
- Market data abstraction in `apps/web/lib/market-data`, currently backed by Yahoo Finance.
- Sandbox order processing in `apps/web/lib/trading/fill-engine.ts`.
- Live brokerage integration through SnapTrade.
- Orders, fills, aggregate positions, transactions, and equity snapshots.
- Vitest tests for much of the sandbox order lifecycle.

However, it is not safe to build autonomous trading directly on the current lifecycle. Phase 0 must address these verified issues first:

1. The sandbox pending-order monitor can select live orders because its query is not account-mode isolated.
2. New orders are dispatched with a fire-and-forget call and no durable queue or recovery path.
3. Multiple app instances can evaluate and fill the same order without an atomic claim or execution idempotency key.
4. Open orders do not reserve cash, shares, or risk; concurrent orders can over-allocate an account.
5. API-key scopes are stored but not consistently enforced at route and account boundaries.
6. Live replace/bulk-cancel, webhook fills, and account reconciliation can diverge from brokerage state.
7. The latest-quote cache and on-demand Yahoo bars are not sufficient for reproducible intraday signals or backtests.
8. No strategy, signal, risk decision, trade-plan, trade episode, journal, or backtest entities exist.

The completed AI-analysis task documents have been preserved in `tasks/archive/`.

## 3. Proposed MVP Trading Mandate

These defaults make “what the bot trades” testable. They require product sign-off in Task 1.

### 3.1 Instruments and venue

| Rule | MVP definition |
|---|---|
| Venue | Toronto Stock Exchange (`XTSE`) only; explicitly exclude TSX Venture (`XTSX`) |
| Instrument | TSX-listed common shares only |
| ETFs | Excluded in MVP; if enabled later, inverse and leveraged ETFs remain prohibited |
| Currency | CAD only; no FX conversion in strategy or risk calculations |
| Direction | Long-only |
| Session | Regular TSX session only |
| Holding period | Intraday; no overnight positions |
| New-entry window | 09:40–15:30 America/Toronto |
| Forced flatten | Begin at 15:50; no position may intentionally remain after the closing workflow |
| Accounts | Sandbox accounts only |

Deferred until separately specified and tested: shorts, TSXV, US venues, options, fractional shares, pre/post-market, swing positions, overnight gap risk, and autonomous live trading.

### 3.2 Point-in-time universe rules

Build the universe once before the session using the active trading profile and revalidate liquidity/tradability immediately before an entry. A symbol is eligible only when every rule passes:

| Rule | Proposed default | Measurement |
|---|---:|---|
| Adjusted price | CAD 3.00–30.00 | Previous regular-session adjusted close; current price must also remain in range at decision time |
| Average daily volume | ≥ 500,000 shares | Mean of the prior 20 completed sessions; user-configurable inside platform guardrails |
| Median dollar volume | ≥ CAD 5,000,000/day | Median of `close × volume` over prior 20 completed sessions; configurable from CAD 3M–10M |
| Intraday relative spread | ≤ 50 bps median and ≤ 75 bps current | `(ask - bid) / midpoint × 10,000`; median over the latest five valid quotes |
| History | ≥ 60 completed sessions | Required for warm-up and level quality |
| Data completeness | ≥ 95% expected regular-session bars | Previous 20 sessions |
| Trading state | Active and not halted/suspended | Provider exchange status plus fresh quote |
| Security type | Common share | Point-in-time reference data, not symbol-name heuristics |
| Corporate action | No unresolved symbol change/split adjustment | Provider reference/corporate-action feed |

Liquidity rules are strict gates, not score bonuses. The engine must record a reason code for every exclusion and the profile version that supplied the threshold.

### 3.3 Market-data requirements

The current Yahoo adapter may remain for manual display, but it is not the execution-grade source of truth. Before implementation, select and validate a provider that contractually and technically supports:

- TSX instrument master and security type.
- Exchange identifier and active/halted state.
- Adjusted daily OHLCV with corporate actions.
- At least 5-minute intraday OHLCV and fresh bid/ask quotes.
- Provider timestamps and documented market-data delays.
- Historical data sufficient to replay the exact strategy.
- Usage rights for storage, derived indicators, and automated decisions.

Do not assume the repository’s documented Polygon key covers TSX. Provider suitability is a blocking spike with official-document evidence.

### 3.4 User trading profiles

Add a per-user, per-account **Trading Profile** so users can configure trading variables without code changes. The profile owns user-tunable defaults for:

- mandate/universe thresholds: price range, ADV20, median dollar volume, spread ceilings, minimum history, allowed venues/security types within platform guardrails;
- scanner thresholds: RVOL, daily change, VWAP/EMA requirements, breakout proximity, headroom, ATR bands, compression bands;
- setup behavior: trigger windows, expiry, cooldowns, retest tolerance, close-location requirements;
- quality gate thresholds: passing score, minimum reward-to-risk, chase limits, spread limits;
- risk policy defaults: risk per trade, portfolio exposure caps, max positions, drawdown/loss stops, participation caps;
- execution preferences: entry order type, limit offset/slippage assumptions, time-in-force, flatten time, paper-fill realism settings.

Profiles are not free-form unsafe overrides. Each setting has platform hard bounds, a documented default, validation, and a reason-code name. Changes create a new profile version. Every universe snapshot, scanner result, quality decision, risk decision, trade plan, and backtest records the exact profile version used.

MVP default: create one conservative `DEFAULT_TSX_INTRADAY` profile per user/account at onboarding. Advanced profile editing can ship behind an explicit “advanced” UI, but the engine should be designed around profile-sourced thresholds from the start so values like liquidity gates are never hard-coded in scanner code.

## 4. Architecture Decisions

### 4.1 Control plane versus execution plane

Keep the existing Next.js application as the control plane and run engine work in a separate, continuously running worker process from the same `apps/web` package:

```text
apps/web (control plane)
  - configuration, dashboards, APIs, manual kill switch
  - reads persisted engine state
  - never owns recurring engine intervals

apps/web/worker (execution plane)
  - market ingestion and bar finalization
  - universe/scanner/setup/risk jobs
  - order dispatch and reconciliation
  - position/exit jobs

PostgreSQL
  - source of truth
  - durable jobs, leases, outbox, idempotency, audit records
```

Start with PostgreSQL-backed jobs using row claims (`FOR UPDATE SKIP LOCKED` or equivalent) instead of adding Redis/Kafka immediately. Extract a separate package only when a second runtime actually needs it. Pure deterministic modules live under `apps/web/lib/trading-engine`; provider and persistence code remains behind ports/adapters.

### 4.2 Deterministic core, side-effecting shell

Pure core modules accept explicit inputs and return values without reading the clock, database, network, environment, or random state:

- indicators and feature calculation,
- scanner predicates,
- support/resistance clustering,
- setup state machines,
- scoring and quality gates,
- risk math,
- trade-plan construction,
- exit decisions.

Adapters own market data, persistence, brokerage calls, clock/calendar, logging, and retries. The same pure functions must run in live shadow mode, paper execution, and backtests.

### 4.3 Bar-close strategy evaluation

Evaluate strategies only on finalized 5-minute bars. Use:

- Daily bars for the higher-timeframe trend and universe metrics.
- Finalized 5-minute bars for VWAP, scanning, setups, and exits.
- Fresh bid/ask quotes for spread validation and execution pricing.

No setup may read an incomplete future bar. Persist the provider timestamp, receive timestamp, finalization state, and adjustment version.

### 4.4 Immutable decisions and versioned configuration

Every `Signal`, `ScoreCard`, `QualityDecision`, `RiskDecision`, and `TradePlan` is append-only. Corrections create a new version; they do not rewrite why a historical trade happened. Every decision stores:

- strategy and strategy-version ID,
- trading-profile version ID,
- risk-policy version ID,
- universe snapshot ID,
- source bar timestamp and data version,
- normalized reason codes,
- input snapshot or stable references,
- engine build/version,
- correlation and causation IDs.

### 4.5 Profile-sourced configuration with platform guardrails

The engine resolves one active trading profile version before any session job starts. Pure core functions receive a validated `TradingProfileSnapshot`; they do not import constants from infrastructure modules or read user settings directly. Profile resolution happens in the side-effecting shell and fails closed when:

- no active profile exists for the account,
- the profile schema version is unsupported,
- a value is outside platform hard bounds,
- a required threshold is missing or unparseable,
- the profile was changed after a decision began and no immutable version was captured.

Platform guardrails are stricter than user preferences. For example, a user may raise liquidity or lower risk, but cannot enable disallowed venues, bypass data-quality gates, exceed risk hard ceilings, or enable live autonomous trading without a separate promotion/interlock.

### 4.6 Fail closed

Missing, stale, contradictory, or unparseable data prevents new entries. Existing protective exits continue to be managed. A provider or worker failure must never silently turn a rejected or unknown decision into an approved one.

## 5. Pipeline Contracts

Define Zod schemas and TypeScript types before implementations. Names are illustrative but the separation is mandatory.

```ts
type TradingProfileSnapshot = {
  profileVersionId: string;
  accountId: string;
  schemaVersion: string;
  mandate: {
    minPriceCad: number;
    maxPriceCad: number;
    minAdv20Shares: number;
    minMedianDollarVolumeCad: number;
    maxCurrentSpreadBps: number;
    maxMedianSpreadBps: number;
  };
  scanners: {
    momentum: { minTodRvol: number; minDailyChangePct: number };
    breakoutCandidate: { maxResistanceDistancePct: number; minHeadroomPct: number; minVolumeSlope: number };
  };
  quality: { minScore: number; minRewardRisk: number; maxEntryChaseAtr: number };
  risk: { riskPerTradePct: number; maxOpenRiskPct: number; maxPositions: number };
};

type MarketSnapshot = {
  symbol: string;
  venue: "XTSE";
  currency: "CAD";
  asOf: string;
  quote: { bid: number; ask: number; last: number; providerTs: string };
  dailyBars: Bar[];
  intradayBars: Bar[];
  tradingState: "OPEN" | "HALTED" | "CLOSED" | "UNKNOWN";
  source: string;
  dataVersion: string;
};

type ScannerHit = {
  profileVersionId: string;
  scanner: "MOMENTUM" | "BREAKOUT_CANDIDATE";
  symbol: string;
  barTime: string;
  passedRules: RuleResult[];
  measuredValues: Record<string, number | string | boolean>;
};

type SetupSignal = {
  profileVersionId: string;
  strategyVersionId: string;
  setup: "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK";
  direction: "LONG";
  triggerPrice: number;
  invalidationPrice: number;
  targetPrice: number;
  expiresAt: string;
  evidence: RuleResult[];
};

type ScoreCard = {
  total: number;
  factors: Record<string, { score: number; max: number; reasons: string[] }>;
};

type QualityDecision =
  | { outcome: "PASS"; profileVersionId: string; scoreCardId: string }
  | { outcome: "REJECT"; profileVersionId: string; reasonCodes: string[] };

type RiskDecision =
  | {
      outcome: "APPROVE";
      approvedQty: number;
      riskAmount: number;
      reservationId: string;
      profileVersionId: string;
      policyVersionId: string;
      expiresAt: string;
    }
  | { outcome: "REJECT"; reasonCodes: string[]; profileVersionId: string; policyVersionId: string };

type TradePlan = {
  signalId: string;
  riskDecisionId: string;
  entry: PlannedOrder;
  protectiveStop: PlannedOrder;
  target: PlannedOrder;
  timeExitAt: string;
  idempotencyKey: string;
};
```

Required invariants:

1. Profile values are validated once into `TradingProfileSnapshot` and passed explicitly into pure engine functions.
2. `SetupSignal` contains no account balance, buying power, or approved quantity.
3. `RiskDecision` cannot alter strategy attractiveness or fabricate an entry/stop/target.
4. `TradePlan` references exactly one passing quality decision and one unexpired risk approval.
5. Execution accepts a `TradePlan`, never a raw strategy signal.
6. Every rejection is persisted with machine-readable reason codes.
7. A symbol/setup/version/session can produce at most one active signal unless an explicit cooldown permits another.

## 6. Market, Universe, and Scanner Design

### 6.1 Market session and data quality

Use an exchange-calendar adapter for holidays, early closes, and America/Toronto DST. Do not hard-code weekdays or 16:00. On every finalized bar:

1. Validate monotonic timestamps and OHLC consistency.
2. Reject negative price/volume and crossed/invalid quotes.
3. Detect missing bars and provider lag.
4. Finalize once; late corrections produce a new data version and invalidate unexecuted downstream decisions.
5. Emit a data-health result before scanner work begins.

Proposed freshness limits:

- Quote age at risk decision: ≤ 10 seconds.
- Finalized 5-minute bar arrival: ≤ 30 seconds after expected close.
- Daily reference data: refreshed before 08:45 and no older than the prior completed session.

### 6.2 Universe job

At 08:45 America/Toronto:

1. Resolve and validate the active trading profile version for the account/session.
2. Load the point-in-time XTSE common-share instrument list.
3. Compute 20-session average shares and median dollar volume.
4. Apply profile-sourced price/liquidity thresholds plus history, completeness, security-type, corporate-action, and active-state gates.
5. Persist `UniverseSnapshot` plus one `UniverseMembership` per evaluated symbol, including exclusion reasons, measured values, and profile version.
6. At decision time, recheck current price, quote freshness, spread, and halted state.

Never reconstruct an old universe from today’s symbols; that introduces survivorship bias.

### 6.3 Scanner A — Momentum

Evaluate each symbol after every finalized regular-session
5-minute bar.

A symbol passes only when all profile-sourced conditions below are true:

1. Participation
   TOD_RVOL >= profile.scanners.momentum.minTodRvol

   Default: 1.50

   TOD_RVOL =
       cumulative regular-session volume through bucket t
       /
       median cumulative volume through bucket t
       over the prior 20 valid regular sessions

2. Intraday strength
   close[t] > session_VWAP[t]

3. Short-term trend
   close[t] > EMA20[t]
   EMA20[t] > EMA50[t]
   EMA20[t] > EMA20[t-1]

4. Session strength (open-to-current, gap-aware)
   (close[t] - today_open) / today_open > profile.scanners.momentum.minDailyChangePct

   Note: despite the legacy `minDailyChangePct` name, the threshold now gates
   the intraday session change, not the vs-prev-close rollup. The scanner
   surfaces both gap % and session change % as evidence so a stock that
   gaps down overnight but reclaims intraday ("Gap down -5%, but session
   momentum +2.6%") can still pass when session change clears the
   threshold.

   Default: 1.0%

5. Volume acceleration
   volume[t] > volume[t-1]
   AND
   regression_slope(volume[t-2:t]) > 0

6. Execution quality
   spread gate passes
   data-freshness gate passes

### 6.4 Scanner B — Breakout Candidate

Evaluate each symbol after every finalized regular-session
5-minute bar.

A symbol passes only when all profile-sourced conditions below are true:

1. Resistance proximity
   Let R1 be the nearest qualified resistance above price.

   0 <= (R1 - close[t]) / R1 <= 1.0%

   Default alert band:
   (R1 - close[t]) / R1 <= 0.5%

2. Intraday strength
   close[t] > session_VWAP[t]

3. Constructive price structure
   The three most recent qualified swing lows are
   non-decreasing within a 0.10 ATR tolerance:

   L2 >= L1 - 0.10 * ATR
   L3 >= L2 - 0.10 * ATR

4. Participation
   3-bar normalized volume regression slope > 0

5. Volatility
   ATR14_5m / close[t] is between 0.5% and 4.0%

6. Reward-to-risk space
   A projected breakout entry and structural stop
   must provide at least 2.0R before the next
   qualified resistance.

7. Execution quality
   spread gate passes
   data-freshness gate passes

Scanner B identifies pre-breakout proximity and structure.
It does not declare a breakout.

Breakout setup detection requires a separate confirmed trigger.

### 6.5 Parallel execution and deduplication

Both scanners may run concurrently after the same bar finalization. Persist independent results, then merge by `(symbol, barTime)`. A symbol hit by both scanners gets both evidence sets, not duplicate market-data fetches or duplicate orders.

## 7. Technical Analysis Engines

### 7.1 Indicator engine

Implement and test pure, incremental-safe calculations for:

- Session VWAP reset at each regular-session open.
- EMA20 and EMA50 on finalized 5-minute closes.
- EMA20 and EMA50 on daily closes for higher-timeframe context.
- ATR14 using Wilder smoothing.
- Volume SMA20 and time-of-day RVOL.
- Rolling highs/lows, true range, body/range ratio, wick ratios, and gap percentage.

Every indicator result includes `value`, `asOf`, `warmupComplete`, and source timeframe. Batch and incremental calculations must match within a documented numeric tolerance.

### 7.2 Volume analysis

Produce explicit features rather than vague labels:

- `rvolTimeOfDay`.
- `volumeVsSma20`.
- `volumeSlope3` and `volumeSlope5`.
- `breakoutVolumeRatio` versus the prior 20 same-time buckets.
- `pullbackVolumeContraction` comparing pullback bars with impulse bars.
- `upVolumeRatio` over the latest N bars.

Volume can strengthen or weaken a setup but cannot override liquidity gates.

### 7.3 Support and resistance

Use only information available at the evaluated bar:

1. Candidate levels: prior-day high/low/close, opening-range high/low after the first 15 minutes, and confirmed pivot highs/lows with three bars on each side.
2. Cluster levels within `max(0.25 × ATR14, 0.30% of price)`.
3. Score each cluster by number of touches, recency, rejection magnitude, and volume at interaction.
4. Mark support/resistance role changes after a confirmed break.
5. Return nearest support below, nearest resistance above, level strength, touches, first/last seen, and provenance.

A pivot requiring future bars becomes usable only after those bars close; backtests and live evaluation use the same confirmation delay.

### 7.4 Candlestick and price action

Candles are context features, not standalone trade signals. Compute:

- Bullish/bearish body direction.
- Body-to-range ratio.
- Upper/lower wick ratio.
- Close location within range.
- Inside bar, outside bar, bullish engulfing, bearish engulfing, hammer/rejection, and wide-range bar.
- Higher-high/higher-low and lower-high/lower-low sequences.

Patterns must have numeric definitions and unit tests. Avoid subjective names without measurable predicates.

## 8. Setup Detection

Implement each setup as a versioned state machine. A setup moves through `WATCHING → ARMED → TRIGGERED → EXPIRED | INVALIDATED`. State is keyed by symbol, setup version, and session.

### 8.1 Strategy 1 — Breakout

**Preconditions**

- Momentum or breakout-candidate scanner hit.
- 5-minute EMA20 > EMA50; daily EMA20 ≥ EMA50.
- Price above session VWAP.
- Qualified resistance has at least two prior touches.

**Trigger**

- A finalized 5-minute close is above resistance by at least `0.10 × ATR14`.
- Breakout-bar volume ratio ≥ 1.5.
- Close is in the top 30% of the bar range.
- Entry is no more than `0.35 × ATR14` above resistance.

**Invalidation and plan inputs**

- Initial invalidation below the larger of the breakout-bar low or resistance minus `0.15 × ATR14`.
- Reject if structural stop distance is outside 0.5–2.0 ATR.
- Signal expires after one completed bar if not entered.

### 8.2 Strategy 2 — Breakout Retest

**Preconditions**

- A valid breakout occurred within the prior six completed bars.
- Price has not closed back more than `0.25 × ATR14` below the broken level.

**Trigger**

- Price revisits within `0.25 × ATR14` of the level.
- Retest volume contracts versus breakout volume.
- A finalized rejection/engulfing bar closes above the level and in its upper half.

**Invalidation**

- Stop below the retest swing low and level buffer.
- Setup invalidates on a close below the level or after six bars without a trigger.

### 8.3 Strategy 3 — VWAP Reclaim

**Preconditions**

- EMA20 > EMA50 or daily trend is positive.
- Price traded below VWAP for at least two completed bars without making a new session low on the trigger bar.

**Trigger**

- A finalized bar closes above VWAP after crossing from below.
- Trigger-bar volume ratio ≥ 1.3.
- Close is in the upper 40% of its range.

**Invalidation**

- Stop below the reclaim-bar low or latest confirmed swing low, whichever is lower within the 2 ATR cap.
- Signal expires after one completed bar.

### 8.4 Strategy 4 — Pullback in Trend

**Preconditions**

- 5-minute and daily EMA20 ≥ EMA50.
- Price remains above VWAP or reclaims it on the trigger bar.
- A prior impulse leg made a higher high.

**Trigger**

- Pullback reaches EMA20, broken resistance, or a qualified support cluster without closing below the structural invalidation level.
- Pullback volume contracts versus impulse volume.
- A bullish rejection or engulfing bar closes above the prior bar high.

**Invalidation**

- Stop below the pullback swing low.
- Setup expires after eight bars or when EMA20 crosses below EMA50.

### 8.5 Strategy 5 — Range Break / Compression

**Preconditions**

- Six to twelve completed bars form a range no wider than `1.5 × ATR14`.
- ATR over the last six bars is ≤ 70% of its 20-bar median.
- Volume contracts into the range.
- At least two upper-bound and two lower-bound interactions exist.

**Trigger**

- A finalized bar closes above the range high by `0.10 × ATR14`.
- Breakout volume ratio ≥ 1.5.
- Price remains above VWAP.

**Invalidation**

- Stop below the range midpoint or trigger-bar low, whichever produces the smaller valid structural risk without violating the minimum stop distance.
- Signal expires after one bar.

All numeric parameters belong to a versioned strategy configuration. Changing a parameter creates a new version and never changes historical decisions.

## 9. Scoring and Trade Quality Gate

### 9.1 Score out of 100

Score only after a setup fully triggers. Persist every factor and explanation.

| Factor | Max | Examples |
|---|---:|---|
| Trend alignment | 15 | 5-minute and daily EMA alignment, price versus VWAP |
| Volume confirmation | 20 | Time-of-day RVOL, trigger volume, pullback contraction |
| Level quality | 20 | Touches, recency, rejection quality, clean role change |
| Trigger quality | 15 | Close location, chase distance, candle structure |
| Liquidity/executability | 10 | Spread headroom and volume participation headroom |
| Reward structure | 15 | Distance to next resistance and attainable R multiple |
| Market regime | 5 | S&P/TSX Composite or approved proxy trend/market breadth |

Default passing score: **70/100**. Each setup can define factor subweights but may not change the total or omit a factor without a new strategy version.

### 9.2 Non-negotiable quality gate

A high score cannot compensate for a hard failure. Reject before risk evaluation when any condition is true:

- Symbol no longer passes universe or tradability checks.
- Quote/bar/reference data is stale, missing, or contradictory.
- Setup is incomplete, expired, duplicated, or invalidated.
- Score < 70.
- Planned reward to structural risk < 2.0R after estimated costs.
- Stop distance < 0.5 ATR or > 2.0 ATR.
- Current spread > 75 bps or five-quote median > 50 bps.
- Nearest resistance prevents the target from reaching 2.0R.
- Proposed entry chases more than the setup-specific ATR limit.
- Entry window is closed.
- A symbol already has an open entry, active plan, or position.

The quality gate answers “is this proposal structurally tradable?” It does not inspect account loss limits or choose quantity.

## 10. Risk Engine

### 10.1 Proposed paper-policy defaults

All values are versioned per account. Production code also imposes hard upper bounds that user configuration cannot exceed.

| Control | Default | Hard ceiling |
|---|---:|---:|
| Risk per trade | 0.25% of start-of-day equity | 0.50% |
| Max total open risk | 1.00% of current equity | 2.00% |
| Daily loss stop | 1.00% of start-of-day equity | 1.50% |
| Peak-to-valley account drawdown pause | 5.00% | 7.50% |
| Max gross exposure | 40% of equity | 60% |
| Max single-symbol exposure | 10% of equity | 15% |
| Max sector exposure | 20% of equity | 30% |
| Max simultaneous positions | 4 | 6 |
| Max consecutive losses | 3, then pause for session | 4 |
| Max position versus ADV20 | 1.00% | 2.00% |
| Max entry versus latest 5-minute volume | 5.00% | 10.00% |

### 10.2 Position sizing

For a long proposal:

```text
riskBudget       = min(equity × riskPerTradePct, remainingDailyRiskBudget)
unitRisk         = entryPrice - stopPrice + estimatedEntryCostPerShare + estimatedExitCostPerShare
riskQty          = floor(riskBudget / unitRisk)
exposureQty      = floor(maxSymbolExposureDollars / worstCaseEntryPrice)
portfolioQty     = floor(remainingGrossExposureDollars / worstCaseEntryPrice)
advQty           = floor(ADV20 × maxAdvParticipationPct)
barQty           = floor(latestCompletedBarVolume × maxBarParticipationPct)
cashQty          = floor(availableCashAfterReservations / worstCaseEntryPrice)
approvedQty      = min(riskQty, exposureQty, portfolioQty, advQty, barQty, cashQty)
```

Use decimal-safe arithmetic and the instrument’s lot/tick rules. Reject when quantity is zero, below the configured minimum notional, or estimated fees/slippage make reward-to-risk fail.

### 10.3 Risk checks

The risk engine evaluates, in order:

1. Global, account, and strategy kill switches.
2. Account mode and autonomous-trading permission.
3. Market session, data health, provider health, worker heartbeat, and broker health.
4. Existing symbol exposure, duplicate plan/order/position, and cooldown.
5. Daily realized P&L, open risk, consecutive losses, and drawdown.
6. Gross, symbol, sector, and position-count limits.
7. Cash/buying power after active reservations.
8. Liquidity participation and gap/slippage buffers.
9. Position size and minimum viable trade.

Unknown values reject with explicit `RISK_DATA_UNKNOWN`; they do not default to zero.

### 10.4 Atomic reservation

Approval and reservation must occur in one database transaction using account-level serialization or row locks:

- Re-read account equity, positions, pending entries, and active reservations.
- Re-evaluate limits.
- Create one expiring `RiskReservation` with unique `(accountId, signalId)`.
- Return approved quantity only after commit.

Execution consumes the reservation exactly once. Expired/canceled/rejected plans release it. Filled entries convert reserved risk to open-position risk. This closes the race where several attractive signals independently spend the same risk budget.

## 11. Portfolio Risk and Hard Account Protection

### 11.1 Portfolio state

Maintain authoritative start-of-day equity, high-water mark, realized P&L, unrealized P&L, open risk to stops, reserved entry risk, gross/net exposure, symbol/sector concentration, and loss streak. Rebuild state from durable ledger/trade data and reconcile it periodically; do not trust only an in-memory counter.

### 11.2 Kill-switch behavior

Kill switches exist at global, account, and strategy levels with actor, reason, timestamp, and optional expiry.

When tripped:

1. Stop creating signals/plans and reject new entries.
2. Cancel unfilled autonomous entry orders.
3. Keep protective stop/exit management active.
4. Do **not** automatically flatten all positions unless a separately configured emergency-flatten action is explicitly enabled.
5. Require manual acknowledgement for data corruption, drawdown, broker divergence, or repeated execution failures.

Automatic trip conditions include:

- Daily loss or drawdown threshold crossed.
- Worker heartbeat stale for more than two expected cycles.
- Market data stale/invalid for two consecutive cycles.
- Broker/local position divergence beyond tolerance.
- Duplicate execution/idempotency invariant violation.
- More than three order submission failures in five minutes.
- Risk ledger cannot reconcile to account/positions.

### 11.3 Live-trading interlock

No autonomous live order is allowed unless all are true:

- Feature flag is enabled in deployment configuration.
- Account has explicit autonomous-live permission.
- Strategy version is promoted for live use.
- Risk policy is approved and within hard ceilings.
- User completes a separate confirmation ceremony.
- Broker capabilities for order type, OCO/bracket behavior, tick/lot size, and market session are verified.

The default remains paper-only even when a live brokerage account is connected.

## 12. Trade Planner and Entry Execution

### 12.1 Trade planner

The planner combines a passing `SetupSignal` with an approved `RiskDecision`; it may not alter the approved quantity or widen the stop.

Default MVP plan:

- One entry order.
- One full-position protective stop.
- One full-position profit target at the nearest qualified level offering at least 2.0R; use 2.0R when no stronger nearer level exists.
- One time exit at 15:50.
- No pyramiding, averaging down, discretionary scale-in, or partial profit taking.

These simple exit rules establish a measurable baseline. Break-even moves, partial exits, and trailing stops are deferred until backtests show that they improve expectancy after costs.

### 12.2 Entry order policy

Autonomous entries do not use unbounded market orders.

- Breakout/range break: buy stop-limit above trigger; limit cap prevents chasing a gap.
- Breakout retest/pullback: limit or stop-limit based on the confirmed trigger.
- VWAP reclaim: stop-limit above reclaim-bar trigger.
- Entry expires with the signal or at the end of the new-entry window.
- If price gaps through the limit cap, skip the trade; never convert automatically to market.

Normalize prices to exchange tick size and validate lot rules before submission.

### 12.3 Durable execution

Use a transactional outbox:

1. Persist plan and `ExecutionIntent` with a unique idempotency key.
2. Commit.
3. Worker claims intent with a lease.
4. Submit to sandbox or broker adapter using the same client order ID.
5. Persist normalized acknowledgement or retryable/non-retryable failure.
6. Reconcile unknown outcomes before retrying submission.

Never submit an order and then blindly retry after a timeout. Query by client order ID first to avoid duplicates.

### 12.4 Paper fill realism

Before trusting paper results, extend the simulator to model:

- Bid/ask-aware entry and exit.
- Configurable slippage based on spread and participation.
- Commission/fee model.
- Partial fills constrained by observed bar volume.
- Latency between decision, submission, and eligibility.
- Stop gaps and adverse stop execution.
- Correct IOC/FOK/extended-hours behavior or explicit rejection when unsupported.

A paper trade must not receive a fill price that could not have occurred in the source quote/bar under the selected model.

## 13. Position Manager and Exits

Represent a trade episode separately from the aggregate `Position`. A trade moves through:

```text
PLANNED → ENTRY_WORKING → OPEN → EXIT_WORKING → CLOSED
                         ↘ CANCELED / REJECTED / ERROR
```

The position manager must:

- Attach every fill to its trade and order leg.
- Recompute quantity, average entry, realized P&L, MAE, MFE, and open risk.
- Ensure protective quantity equals actual open quantity after partial fills.
- Activate target/stop only for filled quantity.
- Implement OCO semantics: when one exit fills, cancel or reduce the sibling.
- Never widen the initial stop or move it farther from price.
- Exit on protective stop, target, setup invalidation if enabled, time stop, end-of-day, or emergency action.
- Reconcile actual orders/positions before every destructive correction.

For MVP, broker-native protective orders are preferred where capabilities are reliable. Server-held exits require a healthy worker/data feed and must trigger a protection fault if those dependencies degrade.

## 14. Journal and Strategy Feedback

### 14.1 Automatic journal

Create a journal entry for every triggered signal, including rejected trades. Capture:

- Universe/scanner evidence.
- Indicator, volume, level, and candle snapshot.
- Setup/version and state transitions.
- Score breakdown and quality-gate reasons.
- Risk decision, limits consumed, and rejection reasons.
- Planned versus actual entry, stop, target, quantity, and costs.
- Order/fill timeline and execution slippage.
- MAE, MFE, hold time, realized P&L, and R multiple.
- Exit reason.
- Optional user notes, tags, and screenshot URL added later.

Rejected signals are essential: without them, the system cannot tell whether risk controls helped or merely suppressed opportunity.

### 14.2 Feedback metrics

Aggregate by strategy version, setup, score band, time of day, market regime, and liquidity band:

- Signal count, gate pass rate, risk rejection rate, and fill rate.
- Win rate, average win/loss in R, expectancy, profit factor.
- MAE/MFE distribution and target/stop efficiency.
- Slippage and fill latency.
- Max drawdown, exposure, and daily-loss-stop frequency.
- Outcomes of rejected signals in shadow mode.

The feedback system proposes observations; it does not mutate strategy parameters automatically. A human creates and promotes a new version after backtest and paper validation.

### 14.3 Backtesting and replay

Use the same pure scanner/setup/score/risk/exit code with a simulated clock and historical adapters. Requirements:

- Point-in-time universe with delisted/renamed securities.
- Adjusted price policy documented and consistent.
- No future bars in pivots, levels, RVOL baselines, or universe data.
- Bid/ask or conservative spread/slippage model.
- Fees and partial-fill assumptions.
- Train/validation/test or anchored walk-forward periods.
- Parameter-set ID, dataset version, engine build, and random seed persisted.
- Benchmark against “no trade,” naive breakout, and approved prior version.

A strategy cannot be promoted because of in-sample win rate alone.

## 15. Persistence Model

Add models incrementally rather than in one large migration. Candidate entities:

### Market and universe

- `Instrument`: point-in-time symbol/reference metadata and venue/security type.
- `DailyBar`, `IntradayBar`: provider timestamps, finalization, adjustment/data version, unique symbol/timeframe/time/version.
- `MarketSession`: exchange date, open/close, holiday/early close.
- `UniverseSnapshot`, `UniverseMembership`: included/excluded plus reason codes, metrics, and `tradingProfileVersionId`.

### User configuration and strategy pipeline

- `TradingProfile`, `TradingProfileVersion`: account-scoped user configuration with validated JSON, platform-bound columns for critical limits, active/draft/archived status, audit fields, and immutable version snapshots.
- `Strategy`, `StrategyVersion`: immutable parameter JSON validated by a versioned schema.
- `EngineRun`: one stage invocation with status, source bar, counts, duration, and errors.
- `ScannerResult`: scanner evidence per symbol/bar.
- `SetupState`: current state-machine checkpoint.
- `Signal`: immutable trigger and entry/invalidation/target proposal.
- `ScoreCard`, `QualityDecision`: factor scores and hard-gate outcome.

### Risk, execution, and lifecycle

- `RiskPolicy`, `RiskPolicyVersion`: platform hard ceilings and derived/default policy values, linked to the trading profile version used for the decision.
- `RiskDecision`, `RiskReservation`.
- `TradePlan`, `ExecutionIntent`.
- `Trade`: one episode with strategy attribution and lifecycle.
- Add strategy/trade/leg/idempotency fields or relations to `Order` and `Fill`.
- `DailyRiskState`, `KillSwitch`.
- `OutboxEvent`, `WorkerLease`, `InboxEvent` for durable/idempotent processing.

### Journal and research

- `JournalEntry` and optional `JournalNote`.
- `BacktestRun`, `BacktestTrade`, `StrategyMetricSnapshot`.

Store frequently queried fields as typed columns. Use JSON only for versioned evidence/config snapshots, never as a substitute for core relations, statuses, timestamps, or monetary fields. Add indexes for every worker claim and account/status/time query. Use unique constraints for event IDs, client order IDs, signal deduplication, and reservation consumption.

## 16. API and UI Contracts

### 16.1 APIs

Add account-scoped, paginated endpoints with shared Zod request/response schemas and a consistent error envelope:

```text
GET  /api/v1/engine/status
GET  /api/v1/engine/runs
GET  /api/v1/engine/candidates
GET  /api/v1/engine/signals
GET  /api/v1/engine/decisions
GET  /api/v1/engine/trades
GET  /api/v1/engine/trades/:id
GET  /api/v1/engine/journal
GET  /api/v1/engine/risk
GET  /api/v1/engine/profile
PUT  /api/v1/engine/profile
POST /api/v1/engine/profile/versions
POST /api/v1/engine/profile/activate
GET  /api/v1/engine/strategies
POST /api/v1/engine/strategies/:id/versions
POST /api/v1/engine/strategies/:id/promotions
POST /api/v1/engine/control/pause
POST /api/v1/engine/control/resume
POST /api/v1/engine/control/emergency-flatten
POST /api/v1/backtests
GET  /api/v1/backtests/:id
```

Control operations require session authentication or dedicated admin scopes; ordinary trading API keys must not gain engine-control privileges by accident. Every mutation accepts an idempotency key and returns the resulting resource. Additive response evolution only.

### 16.2 Dashboard

Add an `/engine` workspace with:

- Status banner: mode, worker/data/broker health, kill-switch state.
- Today’s funnel: universe → scanner hits → signals → quality passes → risk approvals → entries → exits.
- Candidate table with scanner evidence and setup state.
- Decision inspector showing exactly why a signal passed or failed.
- Profile settings page for editable thresholds, guardrail validation, draft/activate flow, and profile-version history.
- Risk dashboard with used/reserved/open risk and active limits.
- Active trade cards with entry, stop, target, R, and exit protection status.
- Journal and strategy-version performance.
- Pause/resume controls with confirmation and reason.

The UI observes and controls persisted state; it must not run strategy calculations in the browser.

## 17. Observability and Operations

On-call questions the telemetry must answer:

1. Did every expected market bar produce exactly one pipeline run?
2. Why was a symbol excluded, rejected, sized, submitted, filled, or exited?
3. Are data, jobs, risk state, local orders, and broker state current and consistent?
4. Has any account exceeded or approached a hard protection limit?

Emit structured events with correlation/causation IDs:

- `bar_finalized`, `universe_built`, `scanner_completed`, `signal_created`.
- `quality_rejected`, `risk_approved`, `risk_rejected`, `reservation_expired`.
- `execution_claimed`, `order_submitted`, `order_acknowledged`, `fill_applied`.
- `position_protection_changed`, `trade_closed`, `reconciliation_mismatch`.
- `kill_switch_tripped`, `engine_paused`, `engine_resumed`.

Metrics use bounded labels only (stage, setup, outcome, provider, account mode), never symbol/user/order IDs. Track:

- Pipeline lag and duration p50/p95/p99.
- Missing/late bars and quote staleness.
- Candidates/signals/approvals/rejections by reason.
- Job queue depth, oldest age, retries, dead letters.
- Order acknowledgement/fill latency and slippage.
- Unprotected-position count and reconciliation mismatches.
- Daily/open/reserved risk versus limits.

Page only on actionable symptoms: unprotected positions, hard-limit breach, duplicate execution, stale engine during market hours, or unresolved broker divergence. Every alert links to a runbook.

## 18. Testing Strategy

### Unit/property tests

- Indicator fixtures and batch-versus-incremental equivalence.
- Scanner boundaries at exact thresholds.
- Level clustering and no-lookahead pivot confirmation.
- Setup state transitions, expiration, and invalidation.
- Score totals and hard-gate non-compensation.
- Decimal position sizing and every risk limit.
- Exit priority and invariant that stops never widen.

### Integration tests with PostgreSQL

- Concurrent risk approvals cannot exceed account limits.
- Multiple workers claim a job/intent/order once.
- Outbox commit, retry, lease expiry, and recovery after process death.
- Duplicate provider/webhook events are idempotent.
- Entry fills create correctly sized protective orders.
- Partial fills resize exits and OCO prevents over-selling.
- Kill switch cancels entries but preserves exits.

### Replay/golden tests

- Fixed historical sessions produce stable candidates, signals, scores, and trades for a strategy/data version.
- Late or corrected bars do not mutate already executed decisions silently.
- Same core logic yields equivalent live-shadow and replay decisions.

### End-to-end tests

- Paper flow from finalized bar to journaled closed trade.
- Daily loss limit blocks later attractive signals.
- Stale data blocks entries while existing exits remain managed.
- Restart worker between plan and submission; order is eventually submitted once.

## 19. Definition of Done and Promotion Gates

### Feature-level definition of done

- Contract schemas, implementation, migrations, tests, telemetry, docs, and runbooks ship together.
- Type-check and relevant unit/integration tests pass.
- Decisions are explainable from persisted records without reading logs.
- Restart and duplicate-delivery tests prove recovery/idempotency.
- New behavior is behind safe, disabled-by-default flags.

### Promotion ladder

1. **Replay:** deterministic historical tests only.
2. **Live shadow:** consumes live data and records decisions; creates no plans/orders.
3. **Paper advisory:** displays approved plans; user submits manually.
4. **Paper autonomous:** worker submits sandbox orders.
5. **Live canary:** later project, minimal capital/one strategy, explicit manual enablement.

Minimum proposed gate before autonomous paper:

- 10 complete shadow sessions.
- No duplicate pipeline runs or unexplained data gaps.
- 100% decision traceability.
- Zero unprotected-position scenarios in fault tests.

Minimum proposed gate before considering live canary:

- At least 30 paper sessions and 100 closed paper trades across supported setups.
- Positive out-of-sample expectancy after modeled costs.
- Profit factor > 1.2 and max drawdown within policy.
- Measured slippage within model tolerance.
- Zero unresolved idempotency, risk-limit, or reconciliation incidents.
- Explicit human review; these thresholds are necessary, not sufficient.

## 20. Implementation Tasks

### Phase 0 — Decisions and safety foundation

#### Task 1: Approve the trading mandate and provider requirements

**Description:** Record the exact MVP scope and select a TSX-capable execution-grade market-data provider based on official capabilities, entitlements, delay, history, halt status, and storage rights.

**Acceptance criteria:**
- [ ] ADR records TSX-not-TSXV, common shares, CAD, long-only, intraday, session times, liquidity defaults, and deferred scope.
- [ ] Provider proof covers each requirement in §3.3 and includes failure/fallback behavior.
- [ ] Current Yahoo data is explicitly classified as display-only or approved for a narrower documented role.

**Verification:** ADR review; one-session provider sample validates symbols, daily bars, 5-minute bars, quotes, timestamps, and halt/trading-state fields.

**Dependencies:** None.  
**Files likely touched:** `apps/web/docs/adr/*`, `apps/web/docs/market-data.md`, environment examples.  
**Estimated scope:** Medium.

#### Task 2: Establish a green baseline and safety regression tests

**Description:** Resolve the existing analysis test/schema mismatch and add failing regression tests for sandbox/live isolation, duplicate fill attempts, process recovery, and account-scoped API access before changing behavior.

**Acceptance criteria:**
- [ ] Existing web and MCP tests are green.
- [ ] Tests reproduce each critical lifecycle flaw listed in §2.
- [ ] No unrelated refactor is included.

**Verification:** `pnpm --filter web test`; `pnpm --filter web type-check`; MCP tests/type-check.

**Dependencies:** None.  
**Files likely touched:** existing route/trading tests and the one mismatched analysis test/schema.  
**Estimated scope:** Medium.

#### Task 3: Isolate sandbox and live execution paths

**Description:** Make account mode an enforced invariant for pending processing, expiration, cancellation, replacement, and fill application.

**Acceptance criteria:**
- [ ] Sandbox workers can never select or mutate live orders.
- [ ] Live cancel/replace paths call broker adapters or reject unsupported operations without local divergence.
- [ ] Tests cover mixed-mode accounts and orders.

**Verification:** targeted trading/route tests and type-check.

**Dependencies:** Task 2.  
**Files likely touched:** `apps/web/lib/trading/fill-engine.ts`, order routes, live engine tests.  
**Estimated scope:** Medium.

#### Task 4: Enforce scopes and account isolation

**Description:** Centralize route authorization so API-key scopes and pinned account IDs are checked consistently for reads, writes, live operations, and future engine control.

**Acceptance criteria:**
- [ ] Cross-account IDs return not-found/forbidden consistently.
- [ ] Sandbox keys cannot access live writes or admin engine controls.
- [ ] Session and API-key behavior has contract tests.

**Verification:** auth/route tests and type-check.

**Dependencies:** Task 2.  
**Files likely touched:** `apps/web/lib/auth/*`, account/order/fill routes and tests.  
**Estimated scope:** Medium.

#### Task 5: Add durable work claiming and execution idempotency

**Description:** Replace fire-and-forget order dispatch and overlapping intervals with durable jobs/outbox, leases, retries, and unique execution keys.

**Acceptance criteria:**
- [ ] Persisted `PENDING_NEW` work survives process restart.
- [ ] Two workers cannot submit/fill the same order twice.
- [ ] Retry distinguishes known failure, unknown outcome, and permanent rejection.

**Verification:** PostgreSQL concurrency/restart integration tests.

**Dependencies:** Tasks 3–4.  
**Files likely touched:** Prisma migration, worker/job modules, order dispatch and tests.  
**Estimated scope:** Medium per incremental migration/worker slice.

### Checkpoint A — Safe execution substrate

- [ ] All tests and type-checks pass.
- [ ] Sandbox/live order processing is isolated.
- [ ] Restart and concurrent-worker tests prove at-most-once effects with eventual recovery.
- [ ] API-key/account boundaries are enforced.
- [ ] Human review before strategy work.

### Phase 1 — Engine contracts and data foundation

#### Task 6: Define engine contracts and reason-code catalog

**Description:** Add Zod/TypeScript contracts for every pipeline boundary and a stable reason-code taxonomy.

**Acceptance criteria:**
- [ ] Strategy/risk/planner boundaries enforce §5 invariants at compile and runtime boundaries.
- [ ] Trading profile schema validates every configurable threshold and rejects values outside platform guardrails.
- [ ] Unknown enum/config/profile versions fail closed.
- [ ] Contract fixture tests cover every variant.

**Verification:** validation tests and type-check.

**Dependencies:** Task 1.  
**Files likely touched:** `apps/web/lib/trading-engine/contracts/*`, contract tests.  
**Estimated scope:** Medium.

#### Task 7: Add versioned engine persistence in small migrations

**Description:** Add market/universe, strategy/decision, risk/execution, and journal models in several rollback-friendly migrations.

**Acceptance criteria:**
- [ ] Unique constraints enforce signal, event, reservation, and submission idempotency.
- [ ] Worker query indexes exist.
- [ ] Historical decisions reference immutable strategy/data/profile/policy versions.

**Verification:** Prisma validation/generation, migration on clean and populated test databases, schema integration tests.

**Dependencies:** Tasks 5–6.  
**Files likely touched:** `apps/web/prisma/schema.prisma`, multiple migration directories, repository tests.  
**Estimated scope:** Split into multiple Medium increments.

#### Task 8: Implement exchange calendar and explicit clock

**Description:** Replace hard-coded weekday/session logic in engine paths with a testable XTSE calendar/clock port.

**Acceptance criteria:**
- [ ] Holidays, early closes, DST, and session boundaries use calendar data.
- [ ] Unit tests use a fake clock.
- [ ] Existing order expiry/equity jobs can migrate without behavior ambiguity.

**Verification:** calendar boundary tests.

**Dependencies:** Task 1.  
**Files likely touched:** `apps/web/lib/trading-engine/ports/clock.ts`, calendar adapter/tests.  
**Estimated scope:** Medium.

#### Task 9: Add validated provider adapter and bar ingestion

**Description:** Parse untrusted provider responses, normalize instruments/quotes/bars, finalize bars once, and persist source/data versions.

**Acceptance criteria:**
- [ ] Invalid/stale/out-of-order data is quarantined and blocks downstream entry work.
- [ ] Duplicate ingestion is idempotent.
- [ ] Historical and live payload fixtures map to identical domain contracts.

**Verification:** provider fixture tests plus database ingestion integration test.

**Dependencies:** Tasks 1, 7–8.  
**Files likely touched:** `apps/web/lib/market-data/*`, `apps/web/lib/trading-engine/adapters/*`, worker jobs/tests.  
**Estimated scope:** Medium per quote/bar/reference slice.

#### Task 10: Build point-in-time universe snapshots

**Description:** Compute and persist the exact §3.2 eligibility rules and decision-time revalidation using the active trading profile version.

**Acceptance criteria:**
- [ ] Every symbol is included or excluded with measured values, reason codes, and profile threshold values.
- [ ] Historical snapshot is reproducible from versioned input data.
- [ ] TSXV, ETFs, stale/halted, illiquid, and insufficient-history fixtures are excluded.

**Verification:** unit fixtures and one provider-backed dry run.

**Dependencies:** Tasks 7–9.  
**Files likely touched:** universe service/repository/worker/test files.  
**Estimated scope:** Medium.

### Checkpoint B — Trusted data foundation

- [ ] A full session can be ingested and replayed.
- [ ] Universe membership is explainable and reproducible.
- [ ] Data-health failures stop downstream entries.

### Phase 2 — Scanner-to-quality vertical slice

#### Task 11: Implement the indicator and volume feature engine

**Description:** Add pure daily/5-minute indicators and volume features with warm-up semantics.

**Acceptance criteria:**
- [ ] VWAP, EMA, ATR, RVOL, and volume features match independent golden fixtures.
- [ ] Batch and incremental results match within tolerance.
- [ ] Incomplete bars never affect finalized features.

**Verification:** unit/property tests.

**Dependencies:** Tasks 6, 9.  
**Files likely touched:** `apps/web/lib/trading-engine/indicators/*`, fixtures/tests.  
**Estimated scope:** Split into Medium increments.

#### Task 12: Implement Momentum Scanner A end-to-end in shadow mode

**Description:** Evaluate, persist, expose, and observe Scanner A on each finalized bar without creating orders.

**Acceptance criteria:**
- [ ] Exact profile-threshold boundary tests pass.
- [ ] One result exists per universe symbol/bar/scanner/profile version.
- [ ] UI/API can show passed and failed predicates.

**Verification:** replay fixture and route tests.

**Dependencies:** Tasks 10–11.  
**Files likely touched:** scanner service/repository/job, API route, tests.  
**Estimated scope:** Medium.

#### Task 13: Implement support/resistance and Scanner B

**Description:** Build no-lookahead level detection and the breakout-candidate scanner.

**Acceptance criteria:**
- [ ] Pivot confirmation delay and level clustering have golden tests.
- [ ] Higher-low, ATR, volume, proximity, and resistance-headroom predicates are explicit and profile-sourced where configurable.
- [ ] Scanner A/B share one normalized feature snapshot per symbol/bar.

**Verification:** unit/replay/route tests.

**Dependencies:** Tasks 10–12.  
**Files likely touched:** levels/scanner modules, repositories, tests.  
**Estimated scope:** Medium.

#### Task 14: Implement price-action features and five setup state machines

**Description:** Add measurable candle features and versioned state machines for the five setups.

**Acceptance criteria:**
- [ ] Every transition, expiry, invalidation, cooldown, and deduplication path is tested.
- [ ] Generated signals contain only strategy proposal data, not account/risk data.
- [ ] Replay cannot observe future bars.

**Verification:** per-setup fixture tests and multi-session replay.

**Dependencies:** Tasks 11–13.  
**Files likely touched:** price-action/setup modules, state repository/job, tests.  
**Estimated scope:** One Medium task per setup during implementation.

#### Task 15: Implement scoring and the quality gate

**Description:** Score triggered setups and persist pass/reject decisions before any account-risk work.

**Acceptance criteria:**
- [ ] Scores total exactly 100 maximum with factor explanations.
- [ ] Every §9.2 hard gate rejects regardless of score.
- [ ] Profile and strategy parameter/version changes do not mutate historical scores.

**Verification:** scoring boundary tests and golden replay.

**Dependencies:** Task 14.  
**Files likely touched:** scoring/quality modules, repositories, tests.  
**Estimated scope:** Medium.

### Checkpoint C — Explainable shadow strategy

- [ ] Live shadow mode produces universe, scanner, setup, score, and gate records.
- [ ] It cannot create a risk reservation, trade plan, or order.
- [ ] Ten-session replay is deterministic and no-lookahead checks pass.

### Phase 3 — Risk-to-paper-trade vertical slice

#### Task 16: Implement versioned risk policies and pure risk evaluation

**Description:** Add risk math, policy hard ceilings, daily/open/reserved risk calculations, and reason-coded decisions.

**Acceptance criteria:**
- [ ] Every control in §§10–11 has exact boundary tests against profile defaults and platform hard ceilings.
- [ ] Missing/stale risk inputs or invalid profile values reject.
- [ ] Strategy score cannot bypass risk rejection.

**Verification:** unit/property tests with decimal edge cases.

**Dependencies:** Tasks 6–7, 15.  
**Files likely touched:** risk policy/evaluator/state modules and tests.  
**Estimated scope:** Medium.

#### Task 17: Add atomic reservations and kill switches

**Description:** Serialize approvals per account, reserve risk/cash, consume/release reservations, and enforce global/account/strategy pauses.

**Acceptance criteria:**
- [ ] Concurrent approvals cannot exceed any account limit.
- [ ] Reservations expire/release/consume exactly once.
- [ ] Kill switch blocks entries while exit protection remains active.

**Verification:** real-PostgreSQL concurrency and fault tests.

**Dependencies:** Tasks 7, 16.  
**Files likely touched:** Prisma migration, risk repository/service, worker/tests.  
**Estimated scope:** Medium.

#### Task 18: Implement deterministic trade planning

**Description:** Build entry, stop, target, expiration, tick normalization, and idempotency key from signal plus risk approval.

**Acceptance criteria:**
- [ ] Planner cannot increase quantity or widen stop.
- [ ] Every plan has entry, protective stop, target, and time exit.
- [ ] Gap-through-limit behavior is skip, never market conversion.

**Verification:** planner unit tests for each setup and tick/lot boundary.

**Dependencies:** Task 17.  
**Files likely touched:** planner module/contracts/tests.  
**Estimated scope:** Medium.

#### Task 19: Upgrade paper execution realism

**Description:** Add spread/slippage/latency/participation/partial-fill behavior and explicitly support or reject each order/TIF combination.

**Acceptance criteria:**
- [ ] Fill price and quantity are bounded by observed market data and configured model.
- [ ] Stop gaps, partial fills, fees, IOC/FOK, and unsupported trailing behavior are tested.
- [ ] Existing manual sandbox orders retain documented behavior or receive a migration notice.

**Verification:** simulator unit and lifecycle integration tests.

**Dependencies:** Tasks 3, 5, 9, 18.  
**Files likely touched:** fill engine/adapters, account settings/schema, tests.  
**Estimated scope:** Split into Medium increments.

#### Task 20: Add trade episodes, bracket/OCO, and position management

**Description:** Connect execution intents to trade lifecycle, protective exits, partial-fill resizing, OCO, and end-of-day exit.

**Acceptance criteria:**
- [ ] No filled autonomous position is left without protection beyond the documented acknowledgement window.
- [ ] Exit legs cannot sell more than the open trade quantity.
- [ ] Stop, target, time exit, cancellation race, and partial-fill paths close/reconcile once.

**Verification:** PostgreSQL lifecycle/fault integration tests and end-to-end paper test.

**Dependencies:** Tasks 5, 17–19.  
**Files likely touched:** schema migration, trade/position manager, order/fill integration, tests.  
**Estimated scope:** Split into Medium increments.

### Checkpoint D — Autonomous paper lifecycle

- [ ] One enabled strategy can run finalized bar → closed paper trade → released risk.
- [ ] Process death and duplicate events do not duplicate orders/fills/exits.
- [ ] Daily loss and kill switches stop entries and preserve protection.
- [ ] Feature remains disabled by default pending rollout approval.

### Phase 4 — Journal, research, and operations

#### Task 21: Build the automatic journal

**Description:** Persist complete planned-versus-actual history for triggered, rejected, canceled, and completed trades.

**Acceptance criteria:**
- [ ] Every decision is reconstructable from journal links/snapshots.
- [ ] MAE, MFE, R, slippage, hold time, and exit reason are calculated.
- [ ] Rejected-signal outcomes can be measured in shadow mode.

**Verification:** journal projection tests over representative lifecycle events.

**Dependencies:** Tasks 15–20.  
**Files likely touched:** journal model/service/API/tests.  
**Estimated scope:** Medium.

#### Task 22: Build deterministic replay and backtesting

**Description:** Run the same pure engine against historical sessions with versioned datasets and conservative execution assumptions.

**Acceptance criteria:**
- [ ] Repeated run with same inputs produces identical outputs.
- [ ] Lookahead/survivorship tests fail intentionally corrupted implementations.
- [ ] Reports include expectancy, profit factor, drawdown, exposure, costs, and benchmark.

**Verification:** golden backtest and walk-forward sample.

**Dependencies:** Tasks 9–21.  
**Files likely touched:** replay/backtest runner, repositories, API, tests.  
**Estimated scope:** Split into Medium increments.

#### Task 23: Add engine APIs and dashboard

**Description:** Expose profile editing plus paginated status/decision/trade/risk/journal views and safe pause/resume controls, then build the `/engine` dashboard.

**Acceptance criteria:**
- [ ] Every list is account-scoped, paginated, validated, and contract-tested.
- [ ] Profile endpoints support read, draft update, version creation, activation, guardrail validation, and audit history.
- [ ] Decision inspector shows reason codes, measured values, and profile thresholds used.
- [ ] Dangerous controls require confirmation and record actor/reason.

**Verification:** route/component tests, type-check, and browser smoke test.

**Dependencies:** Tasks 4, 12–22.  
**Files likely touched:** engine routes, dashboard/components, validation/docs/tests.  
**Estimated scope:** One Medium vertical slice per dashboard view.

#### Task 24: Add observability, reconciliation, and runbooks

**Description:** Instrument the pipeline, add data/order/position/risk reconciliation, alerts, and operational runbooks.

**Acceptance criteria:**
- [ ] The four on-call questions in §17 can be answered from telemetry and persisted state.
- [ ] Fault injection test-trips each critical alert and kill-switch path.
- [ ] Logs redact credentials, payload secrets, and unnecessary user data.

**Verification:** staging fault drills and telemetry inspection.

**Dependencies:** Implement incrementally alongside Tasks 9–23; final gate after Task 23.  
**Files likely touched:** telemetry modules, worker/jobs, health APIs, docs/runbooks.  
**Estimated scope:** Medium per stage.

#### Task 25: Run staged shadow and paper promotion

**Description:** Follow the promotion ladder with explicit reports and human approvals.

**Acceptance criteria:**
- [ ] Replay and ten-session shadow gates pass.
- [ ] Paper advisory fault tests pass before autonomous paper is enabled.
- [ ] Thirty-session/100-trade report exists before any live-canary proposal.

**Verification:** signed promotion checklist and archived metric report.

**Dependencies:** Tasks 1–24.  
**Files likely touched:** configuration, promotion records, operational reports.  
**Estimated scope:** Operational, not a single code change.

## 21. Dependency Graph

```mermaid
flowchart TD
    A[Mandate and provider ADR] --> F[Engine contracts]
    B[Baseline regression tests] --> C[Sandbox/live isolation]
    B --> D[Auth and account isolation]
    C --> E[Durable jobs and idempotency]
    D --> E
    F --> G[Versioned persistence]
    E --> G
    A --> H[Calendar and clock]
    G --> I[Validated ingestion]
    H --> I
    I --> J[Point-in-time universe]
    I --> K[Indicators and volume]
    J --> L[Scanner A]
    K --> L
    L --> M[Levels and Scanner B]
    M --> N[Five setup state machines]
    N --> O[Score and quality gate]
    O --> P[Risk evaluation]
    G --> P
    P --> Q[Atomic reservation and kill switches]
    Q --> R[Trade planner]
    R --> S[Paper execution]
    S --> T[Trade and exit lifecycle]
    T --> U[Journal]
    U --> V[Replay and feedback]
    V --> W[Promotion]
```

## 22. Parallelization Guidance

After contracts and schema are agreed:

- Calendar/provider ingestion and pure indicator fixtures can proceed in parallel.
- Scanner A and support/resistance can proceed in parallel once normalized features are stable.
- UI can use contract fixtures while backend read APIs are implemented.
- Journal projections and observability can proceed alongside paper lifecycle once event contracts freeze.

Must remain sequential:

- Safety fixes before autonomous strategy execution.
- Contracts before shared implementations.
- Quality decision before risk approval.
- Risk reservation before trade plan.
- Trade plan before execution.
- Paper promotion before any live-canary work.

## 23. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| TSX data lacks required real-time/reference rights | High | Blocking provider ADR and one-session proof before engine implementation |
| Lookahead or survivorship bias | High | Point-in-time universes, finalized bars, delayed pivots, replay/golden tests |
| Duplicate orders/fills from retries or workers | Critical | Durable claims, unique keys, inbox/outbox, reconciliation, concurrency tests |
| Several signals over-allocate account risk | Critical | Account-serialized atomic reservations |
| Live and sandbox state cross-contamination | Critical | Phase 0 mode isolation and tests before strategy work |
| Paper fills overstate performance | High | Spread/participation/latency/fee model and measured slippage calibration |
| Server-held exit fails during outage | Critical | Broker-native protection where verified; worker heartbeat and kill-switch faults |
| Strategy overfitting | High | Versioning, walk-forward/OOS evaluation, human promotion, no auto-tuning |
| Unexplainable rejection/trade | Medium | Immutable evidence, reason-code catalog, automatic journal |
| Too much architecture too early | Medium | PostgreSQL jobs first, pure modules in current app package, vertical slices |
| Existing uncommitted work is overwritten | High | Surgical edits, inspect git state before each implementation task, never reset user work |

## 24. Open Decisions Requiring Human Approval

1. Confirm intraday-only and forced-flat behavior versus swing holding.
2. Confirm long-only and common-shares-only MVP.
3. Set median dollar-volume threshold within CAD 3M–10M; this plan recommends CAD 5M.
4. Confirm spread limits of 50 bps median / 75 bps current.
5. Select and fund a TSX-capable market-data plan with required rights.
6. Choose the market-regime source: S&P/TSX Composite index or a documented proxy.
7. Approve default risk thresholds and hard ceilings.
8. Decide whether emergency flatten is manual-only or may auto-trigger for narrowly defined faults.
9. Decide whether users may edit strategy parameters directly or only create draft versions requiring promotion.
10. Confirm the evidence threshold for a future live canary; this plan’s 30 sessions/100 trades is a minimum proposal, not a guarantee of safety or profitability.
