# PAE Strategy Research and Deployment Plan v1.2

**Date:** 2026-10-13 | **Market:** TSX-listed equities | **Currency:** CAD
**Status:** Implementation specification; profitability unvalidated; live execution DISABLED.
**Signals:** completed 5-minute regular-session bars. **Execution:** timestamped quotes/trades and broker events.
**Authority:** Supersedes v1.1 for new implementations. Preserve v1.0/v1.1 as historical proposals; never relabel their results as v1.2.

## 1. Objective, scope and explicit changes

Evaluate whether selling pressure followed by a completed base predicts profitable short-horizon long trades. PAE-R is support rejection; PAE-B is a volume-confirmed breakout. OHLCV stabilization does not establish institutional absorption. Verify BB.TO and K.TO/MU.TO screenshot provenance; duplicated images are not independent evidence.

Changes from the proposals:
- Use running session high in BOTH detector comparisons. Literal v1.0 requires current-bar high to equal the session high; preserve that formulation as a separate optional experiment, not the comparison below.
- Name detectors IMMEDIATE and DELAYED rather than claiming literal v1.0/v1.1 reproduction.
- Restore net executable reward/risk >= 1.5 for PAE-R; introduce the same minimum for PAE-B as an explicit new filter.
- A completed close below the frozen base low cancels the setup before entry. Intrabar undercut-and-recovery remains eligible. This is an explicit new common rule.
- Replace exact next-bar-open fills with causal, bounded next-boundary quote execution.
- Separate independent event studies from capital-constrained portfolios. Live risk starts below research risk.

No margin, shorting, averaging down, discretionary signal overrides, automatic risk scaling or intended overnight holding. Live enablement requires evidence and operator approval, not merely this document.

## 2. Clock and causal data contract

- Store event and receipt time in UTC. Use America/Toronto and an authoritative exchange calendar for session boundaries, DST, holidays and early closes.
- Bars are [start,end), labeled by END time. Opening bar: [09:30,09:35). A trade at 09:35 belongs to the next bar. Pressure decision end-times: 09:45 through 11:30 inclusive.
- Use continuous regular-session trades only; exclude opening/closing auction prints and extended hours. O_session is the first eligible continuous-session trade, not an auction-inclusive daily open. Audit vendor treatment.
- A bar becomes usable only after its end and publication/receipt. Default processing delay: 1 second after boundary; actual availability later than this takes precedence. Backtest, paper and live share this rule.
- Reference bars must be contiguous within the SAME session. Never borrow prior-session bars or compress missing bars. An early candidate lacking six preceding bars is ineligible, not an error requiring a substitute.
- Missing/gapped data, unresolved halts or invalid identifiers/corporate-action mapping before entry cancel that symbol-session. During a position, retain exposure and use recovery rules; never delete its outcome.
- Require positive prices, valid OHLC ordering, nonnegative volume, positive base width and positive volume in each required detector/reference bar. Synthetic/no-volume bars are ineligible.
- Later vendor corrections cannot retroactively change executed decisions. Replay must distinguish data available at the time from corrected history. Split treatment must be consistent within sessions and prior-volume references; fills use raw tradable prices.

## 3. Universe and data readiness

Select 20–40 stocks across sectors by a deterministic point-in-time process; include historically eligible delisted stocks when obtainable and disclose exclusions. Do not force screenshot tickers to qualify.

Before each session, using information through the prior session only:
1. Last eligible close between CAD 5 and CAD 50 inclusive.
2. Trailing 20-session mean continuous-session dollar volume >= CAD 5 million; all 20 observations required.
3. Valid historical identifier, listing status, corporate-action and sector mapping.
4. PAE-B requires valid same-clock-slot volume for all preceding 20 sessions; missing slot history disables that breakout slot.

At entry require positive two-sided noncrossed quotes, spread/midpoint <= 0.0015, quote age <= 1 second, and displayed ask size >= intended quantity. Legitimate locked quotes require source confirmation; otherwise reject. Clock synchronization error must be <= 250 ms.

Use at least 24 complete months where obtainable. Five-minute OHLCV supports detector QA. One-minute OHLCV supports only provisional execution estimates and cannot authorize live deployment. Promotion requires timestamped trades/quotes, available size, venue coverage and eligible trade conditions. Historical quote coverage and live routing must match or have documented conservative reconciliation; distinguish consolidated quotes from TSX-only quotes.

Audit actual historical tick rules, calendar, fees, minimum commissions and broker/account restrictions. Do not assume a universal tick increment or free trading.

## 4. Pressure and base detector

Select the FIRST usable completed bar t in the pressure interval satisfying:

```text
H_session_t = max(high of eligible session bars through t)
(H_session_t - close_t) / H_session_t >= 0.012
close_t < O_session
```

Only one pressure event per symbol/session, even if its subsequent candidates fail.

- IMMEDIATE tests t+1 through t+6 only.
- DELAYED tests t+k through t+k+5 for k=1..19 in ascending completion order; last candidate ends at t+24.
- Each candidate uses its own six immediately preceding bars as reference. A candidate lacking reference history is ineligible. DELAYED may continue to a later candidate with valid history; IMMEDIATE cannot substitute another window.

Let B_H=max(base highs), B_L=min(base lows), W=B_H-B_L. Require:

```text
W > 0
W / B_H <= 0.007
mean(base volume) <= 0.75 * mean(reference volume)
B_L >= 0.998 * min(reference lows)
```

Select the earliest qualifying base and freeze its levels. Stop searching even if it later produces no signal. No re-basing. Signal window is the next six completed bars. A completed close < B_L invalidates BEFORE signal evaluation, including on a potential signal bar; equality does not invalidate. An intrabar undercut with close >= B_L is allowed. After entry, stops/targets/time exits govern the position.

States: ELIGIBLE -> PRESSURE -> SEARCH_BASE -> BASE_FROZEN -> SIGNAL_SELECTED -> ENTRY_ATTEMPTED -> OPEN -> CLOSED. Terminal alternatives: NO_PRESSURE, NO_BASE, INVALIDATED, NO_SIGNAL, REJECTED, UNFILLED. Terminal state ends that variant/symbol/session. R/B have independent signal states but the same selected base.

## 5. Signals and frozen order plan

### PAE-R

Select FIRST signal-window bar satisfying:

```text
low <= B_L + 0.25 * W
close >= B_L + 0.40 * W
```

Strategy entry ceiling = B_L + 0.60*W. With maximum order entry L:
- Stop S = B_L - 0.0005*L, rounded DOWN to an eligible price.
- Target T = B_H, rounded DOWN.
- Require S < L < T and net planned reward/risk >= 1.5.

### PAE-B

Select FIRST signal-window bar satisfying:

```text
close > B_H * 1.0005
volume >= 1.5 * mean(same-slot volume in preceding 20 sessions)
high > low
(close-low)/(high-low) >= 0.75
```

Strategy entry ceiling = signal close*1.002. Entry quote ask must be > B_H.
- S = B_H - 0.25*W, rounded DOWN.
- Require 0 < (L-S)/L <= 0.01.
- T = L + 2*(L-S), rounded DOWN; require T > L.
- Require net planned reward/risk >= 1.5.

### Order price contract

At the first valid quote after signal availability and processing delay, L is the smaller of the strategy ceiling rounded DOWN and the next eligible price one tick above ask. Reject if L < ask or any admission condition fails. This one-tick entry envelope is a policy default, not verified slippage evidence.

Compute S/T from L and freeze them BEFORE submission. Favorable actual fills do not re-optimize levels. PAE-B checks the lower-entry condition on the observed ask; favorable price improvement below B_H is permitted. If actual fill price <= S, cancel the remainder, protect/exit any fill and log an anomaly. The cap-based frozen target is an explicit change from calculating a 2R target from final average fill.

## 6. Execution, partial fills and exits

1. Entry window begins at the boundary that closes the signal bar, after its actual availability and processing delay. Deadline: boundary + 5 seconds. Use the first valid quote; if it fails admission, terminate rather than searching for a better quote. No valid quote by deadline means UNFILLED.
2. Submit ONE marketable buy LIMIT at L, IOC. No repeat submissions to chase a setup. Verify broker support before live enablement; unsupported IOC is a blocker, not permission to substitute an order type.
3. Backtest entry uses ask plus configured adverse entry slippage, subject to L, recorded size and actual data/order latency. Default adverse entry slippage: one tick; test zero/one/two ticks separately. An entry that would exceed L is unfilled, not forcibly priced at L.
4. Partial fills: accept filled quantity, cancel the IOC remainder, never top up. Every filled share requires immediate protection. After IOC completion is reconciled, recompute net RR and planned loss for actual quantity and fees. If reward <= 0, net RR < 1.5 or a risk limit fails, perform a coordinated immediate exit, not continued target holding. Preserve the fill and recovery loss; never retroactively mark it rejected. Pre-entry checks validate intended quantity; partial quantities are a modeled execution risk with this fixed recovery policy. Size-only snapshots provide conservative capacity estimates, not proof of priority or obtainable fills.
5. Sell STOP-MARKET at S and sell LIMIT at T, server-side OCO/bracket quantities synchronized to actual fills. Broker trigger semantics, acknowledgement delays and stop persistence must be verified and reproduced. No loosening stops.
6. Target fill requires an active acknowledged order and executable bid >= T. Fill conservatively at T up to available bid size; keep protection for the residual quantity. Do not infer a fill solely from a last-trade touch. Queue/routing uncertainty requires additional conservative stress.
7. Stop trigger follows verified broker semantics. Fill at first executable bid after trigger plus order latency, less adverse exit slippage; gaps fill at available prices, never automatically at S. Sweep/partial-fill behavior and insufficient top-of-book size must be modeled; do not liquidate unlimited size at one quote.
8. Default adverse stop/time/emergency exit slippage: one tick. Stress two ticks and empirical upper-tail costs. Quotes already incorporate spread; do not charge it twice.
9. Entry bar is holding bar ONE: entry near 10:05 exits at the 10:20 boundary after [10:05,10:10), [10:10,10:15), [10:15,10:20). A five-second delayed fill does not extend the deadline.
10. Time exit reconciles pending exits/fills before selling residual shares at executable quotes with actual latency. Known event sequence governs ordering. At unresolved simultaneous timestamps: protective stop, target, then time exit. OHLC-only stop/target ambiguity is stop-first and labeled provisional.
11. No entries at/after min(15:00 ET, session close minus 30 minutes). Cancel entries at cutoff. Start emergency flattening by session close minus 10 minutes.
12. Halts/outages may prevent timely exits. Preserve server-side protection, alert and exit at the first executable opportunity after recovery. Log overnight exposure as a breach; do not pretend a flat-by-close guarantee exists.

### Historical timing and residual-fill model

Use recorded receipt/publication times when available. Without them, reconstruct bar availability as end + a preregistered measured conservative provider delay, and quote receipt as event time + measured conservative feed delay; label reconstructed history. Without measured delay evidence, runs remain provisional and cannot pass promotion. Decision time is max(bar availability, boundary + processing delay). Admission quotes must have event time >= decision time, receipt time >= decision time, and freshness valid at receipt. Entry submission must occur strictly before boundary + 5 seconds; a reconciled fill of an already-submitted IOC may arrive later and must be retained.

Replay in receipt-time order, then trustworthy source sequence. For unresolved equal-time events use: existing fills/acknowledgements and triggered stops; market updates; completed bar publication; cancel confirmations; scheduled time/risk exits; new admissions. Within a category use event time, source ID, symbol and stable recorded row index. Never reorder a late event backward into a past decision. Exit precedence in rule 10 applies where competing exits remain unresolved. Validate this ordering against actual broker sequences before promotion.

Execution uses the execution-time ask/bid after frozen order latency, not automatically the admission quote. Full-depth mode consumes recorded levels with adverse slippage and updates residual quantity; top-of-book fallback consumes at most displayed size once per distinct quote update and waits for a newer update. Do not reuse unchanged displayed liquidity for repeated fills. Target residual stays working until stop/time exit; stop/time residual remains a closing order and is evaluated at each new eligible quote until flat. Later stop/target orders cannot sell shares already allocated to another pending exit. Depth mode, fallback assumptions and broker modification/cancellation latency must be frozen in the manifest. Missing size/depth or unbounded residual duration is an execution limitation disclosed and stressed, not a fabricated fill.

Fees are charged according to verified broker per-order/per-execution/per-day aggregation, frozen in the manifest. Planned reward/loss use all-target/all-stop paths; mixed target/stop/time paths pay every actual applicable fee. Freeze filled-position 1R after IOC reconciliation from its all-stop planned loss and known entry fees; do not revise this denominator when later mixed exits add costs. Also retain original reserved risk. Partial-fill recovery and residual exit costs belong in realized P&L.

## 7. Net costs, quantity and portfolio policy

For whole-share q at cap L:

```text
reward(q) = q*(T-L) - target-path total fees(q)
loss(q) = q*(L-S+stop_slippage_allowance) + stop-path total fees(q)
net_RR(q) = reward(q)/loss(q)
```

Fees include entry/exit commissions, minimum tickets and applicable routing/venue fees. Entry adverse movement is bounded by L; bid/ask models already include spread. Require positive reward/loss and net_RR >= 1.5. Define reported 1R as frozen planned loss for filled quantity using actual applicable fees; also retain original reserved loss. Realized loss can exceed 1R. Do not mix cost-inclusive R with raw price-risk R.

Choose the largest q satisfying fee-aware loss, net RR, cash, liquidity and position caps by a deterministic bounded integer search. If none qualifies, skip. Reserve buy fees plus a 1% cash buffer on order notional. Buying power means broker-verified usable cash for the account, including settlement/reuse restrictions, not equity used as a cash proxy.

Research portfolio policy defaults (versioned choices, not proven safe limits):
- Planned loss/trade <= 0.5% session-start marked equity.
- Open plus pending reserved planned loss <= 1.0% session-start equity.
- Invested plus reserved capital <= 90% current marked equity and actual available buying power; no leverage.
- At most two open/pending positions, one per symbol, one accepted entry attempt per symbol/session in a combined portfolio.
- Simultaneous candidates: earliest availability time, then symbol ascending. Initially deploy one preselected detector/strategy combination. Combined R/B deployment requires separately frozen arbitration and validation.
- Infeasible signals are rejected, not queued. Release cash/risk reservations only after reconciled cancellation/fill.

At session net realized plus marked unrealized P&L <= -1% of starting equity, stop new entries. At <= -1.5%, cancel entries and flatten when executable. At marked drawdown >= 5% from equity high-water, suspend pending review. Mark longs to executable bid including estimated closing fees; thresholds are actions, not guaranteed loss ceilings. Never reset high-water to bypass suspension.

OHLC-only CAD 0.005/0.01/0.02 per-share round-trip cost cases are provisional sensitivity: replace synthetic spread/slippage components, do not duplicate quote-derived costs. Include actual minimum commissions. Quote-level primary results use actual schedules and adverse execution stresses.

## 8. Experiments, controls and reproducibility

Four v1.2 combinations: R/IMMEDIATE, R/DELAYED, B/IMMEDIATE, B/DELAYED. First run independent event studies; then capital-constrained portfolios. When the immediate base qualifies, both detectors must produce identical decisions under identical downstream inputs/policy.

Report immediate-qualified, delayed-only-qualified and neither-qualified cohorts. Nineteen overlapping delayed windows are not independent samples. Delayed-only trades establish incremental value; more opportunities alone do not prove improvement.

Controls retain causal eligibility, cost/sizing, invalidation and comparable stop/time geometry:
1. Random offset 1..6 after each qualifying base, drawn at base completion with recorded seed before outcomes. Apply the selected strategy entry gates and frozen-price construction at that offset without requiring its rejection/expansion candle condition. For B, reference the selected offset close for the ceiling and retain the ask > B_H gate. Log infeasible/rejected offsets. This tests conditional timing, not the existence of the base.
2. Support rejection without pressure: scan six-bar candidate bases completing 10:00–13:30, same base criteria, earliest qualified base, same R rules and no re-base.
3. Ordinary breakout without pressure/base qualification: resistance/range from six completed bars immediately preceding a signal candidate, W > 0, same B candle/entry/exit conditions, first qualifying signal completing 10:00–14:00. No width/volume-contraction/low-extension qualification.

Stratify by clock time, lagged volatility, sector, spread and liquidity; report unequal feasibility/coverage. Do not infer superiority from unmatched populations. Fix numerical regime definitions in the run manifest using lagged/contemporaneous data before evaluation; labels cannot use the eventual session outcome.

Development: first 12 months; validation: next 6; untouched final: next 6. Exact dates frozen before results; any different lengths require advance registration. No position crosses a split boundary. Select at most ONE deployment candidate on development/validation BEFORE final-test inspection. Other final combinations are descriptive, not alternative deployment winners. A changed candidate after final inspection requires new untouched future confirmation. Predeclare selection/multiple-comparison treatment for all trial-based claims.

Manifest: spec/config/code/data hashes, eligibility snapshots, calendar/tick/corporate-action versions, exact splits, fee schedules, processing/order/protection latency, quote coverage, slippage, regime definitions, controls and seeds. Freeze measured broker latency before final testing; absent broker measurements, results remain provisional. Preserve every event, rejection, order/fill/position ledger and equity series. Identical inputs must replay identically.

After baseline results, optional preregistered experiments: same-clock normalized base volume, width 0.5/0.7/0.9%, volume ratio 0.60/0.75/0.90, hold 5/10/15 minutes, causal higher-low confirmation or directional efficiency. Record every trial. Base slope and distance from original pressure are diagnostics, not untested filters.

## 9. Evidence and promotion gates

Report event funnel, net CAD/R expectancy, win/loss size, win rate, profit factor, marked portfolio drawdown, losing streak, MAE/MFE, hold time, costs, partial fills, unclosed exposure, rejection rates and symbol/sector/month concentration. Keep losses and no-trade periods.

Use >= 10,000 session-day block bootstrap resamples preserving cross-symbol dependence. Compare five-session blocks for serial dependence and leave-one-symbol-out results. Predeclare interval method and seed; use the more conservative lower endpoint of one-day/five-day block analyses for promotion. Insufficient counts under the gates below mean INCONCLUSIVE. To test Monte Carlo stability, repeat the interval calculation with a second preregistered seed; if either conservative lower endpoint is <= 0, or endpoints differ by > 0.05R/trade, do not promote. Extend unchanged future sampling or preregister a larger resampling count without changing strategy rules.

Policy gates, frozen before testing, not guarantees:
- Final untouched candidate has >= 100 executed trades across >= 60 distinct sessions; extend forward unchanged if insufficient. Aim for >= 200 development/validation trades without treating count as proof.
- Final net expectancy > 0 and predeclared lower 95% block-bootstrap endpoint > 0; selection treatment documented.
- Net profit factor >= 1.2 and positive net expectancy with two-tick adverse EXIT slippage at baseline admitted entries. This tests loss economics without implicitly widening the entry limit.
- Separately report zero/one/two-tick ENTRY execution stress with L/S/T/intended q and strategy configuration fixed; use execution-time quotes and preserve cap-driven rejections. Two-tick stress can legitimately eliminate most entries because the envelope is one tick. Zero stressed fills mean NO_EXECUTION, not positive expectancy; fewer than 30 trades across 20 sessions means INCONCLUSIVE_EXECUTION. These entry scenarios measure capacity and are not a mandatory positive-expectancy gate when too sparse. Require the baseline one-tick scenario to satisfy the full main evidence gates; any wider entry envelope is a separate strategy version.
- Capital-constrained marked drawdown < 5%, no impossible cash/risk use, operational rules correctly simulated.
- No symbol > 25% of trades or > 30% of summed positive symbol contributions; removing highest net-contributing symbol leaves aggregate net expectancy > 0.
- DELAYED additionally requires delayed-only net expectancy and its lower 95% bound > 0. Otherwise its incremental evidence is inconclusive, not approved.

RETAIN authorizes the next stage only; REJECT means unsuitable evidence/feasibility; INCONCLUSIVE means more unchanged future data or better execution data is required. Neither profit factor nor a confidence interval certifies future profits.

## 10. Engineering acceptance tests

Automated fixtures must cover:
- Running-high/current-bar-high difference and first-event selection.
- Opening auctions, DST, early closes, boundary attribution and delayed data receipt.
- Missing reference history, gaps, zero width/volume, invalid OHLC and slot warmup.
- Nineteen delayed windows, earliest selection, frozen levels and no re-base.
- Signal-window boundaries; invalidation before signal; undercut recovery; first rejection ends setup.
- Prior-20-session normalization excludes present/future session.
- Strict price comparisons, tick rounding, small q/minimum fees and infeasible net RR.
- Stale/crossed quotes, deadline expiry, slippage beyond cap, size limits and partial fills.
- Gap stops, ambiguous sequencing, partial exits, target queue uncertainty and third-bar time exit.
- Simultaneous signals, reservation release, settlement constraints and circuit breakers.
- Unknown order state, duplicate prevention, cancel/fill races, rejected protection, disconnect/restart, OCO race and emergency flattening.

Causality: perturbing future data cannot alter prior decisions. Replay parity: identical causal inputs produce identical detector decisions in backtest and paper/live; execution differences must be reconciled, not hidden. Manually audit >= 50 randomly chosen symbol-sessions including failures. Do not tune rules to those outcomes.

## 11. Live contract and staged launch

Live defaults OFF. Configuration immutable per session. Isolate paper/live accounts and credentials; use least privilege and account allowlist. No secrets in source, manifests or logs.

A mandatory deployment manifest identifies operator/on-call contacts, broker/account, permissions, provider/coverage, verified fees/ticks/calendar, IOC/OCO and partial-fill semantics, stop trigger basis and persistence, allowed symbols, measured latency, size/capital caps, alerts and recovery runbook. Unset fields block live startup. Unsupported broker capabilities block deployment, not silent substitution.

Safety requirements:
- Persist intent and unique client-order ID before submission. Timeout means UNKNOWN; query/reconcile before any retry. Never blindly duplicate orders.
- On restart/disconnect reconcile broker positions, orders and fills before enabling entries. Mismatch disables entries and alerts; broker truth overrides local expectations.
- Server-side bracket protection required. Every filled share must have confirmed protection within 2 seconds of fill notification. Rejection/delay cancels remainder, disables entries and requests reconciled emergency exit. Protection gaps remain risk and are recorded.
- Quote age > 1 second blocks entry. Heartbeat outage > 5 seconds blocks new entries, cancels pending entries when reachable, keeps server-side stops and alerts. No blind liquidation through an uncertain/disconnected broker.
- Before time/emergency exit, reconcile residual quantity and cancel/coordinate competing exits. OCO races must not create shorts; unexpected shorts require immediate reconciliation and flattening.
- Log event/risk/order/ack/fill/protection/equity state. Alert on unprotected exposure, unknown orders, discrepancies, loss limits and failure to flatten. Manual kill switch must work independently of the strategy process.

Launch stages:
1. DETECTOR QA: section 10 tests and manual audit pass; data contract approved.
2. BACKTEST: preselected candidate passes section 9 with quote-aware execution and realistic portfolio constraints.
3. PAPER/SHADOW: unchanged configuration for >= 30 sessions AND >= 50 filled opportunities; extend if sparse. Zero unexplained detector divergences, duplicate orders, protection/reconciliation defects. Compare shadow quotes and real fee schedules with modeled execution; persistent excess costs require revalidation. Paper fills do not prove liquidity.
4. BROKER FAILURE DRILLS: sandbox/replay tests partial fills, rejects, timeout/UNKNOWN, disconnect, restart, halt, OCO races and kill switch. Operator approves launch checklist and verifies automation/account/data permissions.
5. SUPERVISED LIVE CANARY: risk <= 0.1% session-start equity/trade, aggregate <= 0.2%, one position, invested/reserved <= 25% equity, no leverage. Net RR must still pass real minimum fees at small q; otherwise do not trade. Stop entries at daily P&L <= -0.3%, emergency-flat action at <= -0.5%, suspend at >= 2% marked drawdown. Limits can be exceeded by gaps/halts.
6. CANARY REVIEW: >= 20 live sessions AND >= 30 filled trades; zero operational safety breaches and no persistent costs outside prevalidated stress envelope. This checks operations, NOT proof of edge. Scaling requires explicit operator approval and portfolio/execution revalidation, never automatic escalation to 0.5%.

Validate canary sizing/fees/capital constraints on historical and paper replay before enablement; research-sized success alone does not establish small-account feasibility.

Cost-persistence gate: for each filled trade define implementation cost in R as signed adverse entry difference from admission ask plus adverse sell difference from the executable bid when each exit is initiated, weighted by quantities, plus actual fees, divided by frozen 1R. Favorable execution may reduce this cost. Match each trade to its recorded two-tick exit-stress modeled cost under the same quantity, exit timing and fees; invalid/missing matches block promotion. Three consecutive nonoverlapping blocks of 10 filled trades each with mean observed cost exceeding mean matched stressed cost trigger suspension and revalidation; fewer than 30 matched trades cannot clear this gate. Evaluate this in paper/shadow and canary; use actual quotes for shadow estimates and actual fills for canary. Any operational safety breach triggers immediate suspension regardless of block counts. This preregistered policy default may be revised only before the relevant stage begins, not after unfavorable observations.

Rollback: disable admission, cancel pending entries, reconcile, preserve protection until coordinated exit, flatten residual positions when executable, archive evidence and investigate. Restore only approved software/config after reconciliation and operator approval. Strategy changes require new appropriate research/paper gates; risk/quantity changes require execution/portfolio revalidation. Never erase losses or reset high-water to evade suspension.

## 12. Implementation tasks and artifacts

1. DATA: audit provider, calendar, ticks, fees, universe, corporate actions and quote coverage. Acceptance: causal inputs and quantified exclusions; immutable manifest.
2. DETECTOR: shared pressure plus IMMEDIATE/DELAYED state machines. Acceptance: fixtures, future-perturbation test and 50-session audit.
3. EXECUTION: quote/order/fill ledger, partial fills, fee-aware frozen prices, time exits and halt handling. Acceptance: edge cases and broker-semantic replay tests.
4. RESEARCH: four combinations and fixed controls; select candidate before final test. Acceptance: reproducible positive/negative findings and uncertainty report.
5. PORTFOLIO: reservations, arbitration, marked equity and risk controls. Acceptance: no impossible capital use; research and canary risk profiles replayed.
6. PAPER: isolated broker adapter, durable audit and monitoring. Acceptance: required duration/opportunities plus drills and reconciliation.
7. LIVE: deployment manifest and signed release checklist. Acceptance: approved supervised canary, tested kill switch, daily reconciliation; scaling separate.

Required artifacts: hashed spec/config; data audit; QA report; independent/portfolio backtests; final-test decision record; paper execution comparison; broker capability checklist; signed launch checklist; emergency/rollback runbook; daily live journal. Implementation stack and executable build/test commands belong in the chosen repository implementation plan; none are invented here.

**Readiness:** Rules are specified for implementation. No backtest, paper or live gate has passed by writing this plan. Profitability, data availability and broker compatibility remain unverified. Live trading stays prohibited until evidence gates, operational tests and explicit approval are complete.
