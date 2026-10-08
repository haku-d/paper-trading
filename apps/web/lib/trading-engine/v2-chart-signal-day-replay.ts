import { Decimal } from "@prisma/client/runtime/library";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Bar, BarMeta, Quote } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE_V2, TradingProfileSnapshotV2Schema, TradingProfileSnapshotSchema, type TradingProfileSnapshotV2 } from "./trading-profile";
import { decideV2Entry, type V2RunnerInput } from "./v2-runner";
import { buildV2ScoreInput } from "./v2-chart-features";
import { computeMomentumScore } from "./momentum-score";
import { buildMarketRegimeInputFromBars, classifyMarketRegime, calculateVwapFromBars, type MarketRegimeDecision } from "./market-regime";
import { decideBarAction } from "./bar-state-machine";
import { classifyGap, type GapDecision } from "./gap-classifier";
import { detectTradeCandidateSignals, type TradeCandidateSignal } from "./trade-candidate-markers";
import { selectChartEntrySignal, evaluateChartSignalQuality } from "./chart-signal-entry";
import { calculateChartAtr14, CHART_ATR_MIN_BARS } from "./chart-entry-volatility";
import { areChartBarsValid } from "./chart-market-snapshot";
import { evaluateChartDailyLiquidity } from "./chart-daily-liquidity";
import { evaluateRiskDecision } from "./risk-evaluation";
import { getXtseSession, getZonedParts, type XtseSession } from "./xtse-calendar";

export interface V2ChartSignalDayReplayInput {
  profile: TradingProfileSnapshotV2;
  symbol: string;
  date: string;
  initialBalance: string;
  /** Caller-trusted CAD/TSX symbol fixtures; the pure core cannot verify provider metadata. */
  intradayBars: Bar[];
  dailyBars: Bar[];
  /** Caller-trusted CAD/Toronto benchmark fixtures for the first configured proxy. */
  benchmarkBars: Bar[];
  benchmarkDailyBars: Bar[];
  /** Historical spread fixtures keyed by bar OPEN time (Unix seconds). Missing remains missing. */
  spreads?: ReadonlyArray<{ time: number; bid: number; ask: number }>;
  /** Events known at session open; caller must not supply hindsight-only events. */
  corpActionEvents?: V2RunnerInput["corpActionEvents"];
  slippageBps?: number;
  /** Test seam: receives only a copy of the completed prefix. Entry gates are never overridden. */
  detectSignals?: (bars: Bar[]) => TradeCandidateSignal[];
}

export interface V2ReplayTrade {
  id: string;
  symbol: string;
  signal: string;
  signalAt: string;
  entryAt: string;
  entryPrice: string;
  quantity: string;
  stopPrice: string;
  targetPrice: string;
  entryCommission: string;
  /** For unknown intrabar touches, exitAt is the observation close, not an exact fill time. */
  exitAt: string | null;
  exitTiming: "BAR_OPEN" | "BAR_CLOSE" | "INTRABAR_UNKNOWN" | null;
  exitPrice: string | null;
  exitReason: string | null;
  exitCommission: string | null;
  realizedPnl: string | null;
}

export interface V2ReplayTimelineRow {
  barTime: string;
  asOf: string;
  visibleBars: number;
  benchmarkVisibleBars: number;
  regime: MarketRegimeDecision | null;
  gapBand: GapDecision["band"];
  /** Signed percentage points: +0.5 means a +0.5% opening gap. */
  gapPct: number;
  signal: string | null;
  score: number | null;
  decision: "NO_SIGNAL" | "REJECTED" | "ENTRY_PENDING" | "ENTERED" | "HOLD" | "EXITED";
  reasons: string[];
  cash: string;
  equity: string;
  realizedPnl: string;
  unrealizedPnl: string;
}

export interface V2ChartSignalDayReplayResult {
  run: { mode: "V2_HISTORICAL_CHART_REPLAY"; profileVersionId: string; symbol: string; benchmarkSymbol: string; date: string; interval: "5m"; initialBalance: string };
  summary: { barsProcessed: number; trades: number; closedTrades: number; wins: number; losses: number; rejectedEntries: number; endingCash: string; endingEquity: string; realizedPnl: string; unrealizedPnl: string; commissions: string; pendingEntry: boolean };
  timeline: V2ReplayTimelineRow[];
  trades: V2ReplayTrade[];
  assumptions: string[];
}

// The production schema strips some unknown keys. Reject them rather than silently
// accepting a typo, while retaining the schema's documented optional/default fields.
function rejectUnknownKeys(raw: unknown, parsed: unknown, path = "profile"): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const known = parsed as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(known, key)) throw new Error(`Unknown profile field: ${path}.${key}`);
    rejectUnknownKeys(value, known[key], `${path}.${key}`);
  }
}
function validateProfile(raw: unknown): TradingProfileSnapshotV2 {
  const parsed = TradingProfileSnapshotV2Schema.parse(raw);
  rejectUnknownKeys(raw, parsed);
  return parsed;
}

export function resolveV2ReplayProfile(ref: string, cwd = process.cwd()): TradingProfileSnapshotV2 {
  if (ref === "DEFAULT") return validateProfile(DEFAULT_TRADING_PROFILE_V2);
  const raw: unknown = JSON.parse(readFileSync(resolve(cwd, ref), "utf8"));
  const candidate = raw && typeof raw === "object" && "profile" in raw ? raw.profile : raw;
  return validateProfile(candidate);
}

function normalizeTsxSymbol(raw: string): string {
  const symbol = raw.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]*\.TO$/.test(symbol)) throw new Error("Replay requires exactly one TSX symbol ending in .TO");
  return symbol;
}

function validateReplayBarMeta(meta: BarMeta, symbol: string, interval: "5m" | "1d"): void {
  const label = `${symbol} ${interval}`;
  if (!meta || typeof meta !== "object") throw new Error(`Missing bar metadata for ${label}`);
  if (typeof meta.currency !== "string" || meta.currency.trim().toUpperCase() !== "CAD") throw new Error(`Invalid bar metadata for ${label}: expected currency CAD`);
  if (typeof meta.exchange !== "string" || !["TOR", "TSX", "XTSE"].includes(meta.exchange.trim().toUpperCase())) throw new Error(`Invalid bar metadata for ${label}: expected Toronto venue TOR/TSX/XTSE`);
  if (typeof meta.symbol !== "string" || meta.symbol.trim().toUpperCase() !== symbol) throw new Error(`Invalid bar metadata for ${label}: symbol mismatch`);
  if (meta.interval !== interval) throw new Error(`Invalid bar metadata for ${label}: expected interval ${interval}`);
}

const money = (value: Decimal) => value.toFixed(4);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
function dateKey(seconds: number): string {
  const p = getZonedParts(new Date(seconds * 1000));
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
function replaySession(date: string, profile: TradingProfileSnapshotV2): XtseSession {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error("Invalid replay date");
  const session = getXtseSession(new Date(`${date}T16:00:00Z`), { cutoffMinutes: profile.session.closeCutoffMinutes });
  if (!session.isMarketDay || !session.openAt || !session.closeAt || !session.forcedExitAt) throw new Error(`No XTSE session for ${date}`);
  return session;
}
function sessionBars(input: Bar[], session: XtseSession, label: string): Bar[] {
  const bars = input.filter(b => b.time * 1000 >= session.openAt!.getTime() && (b.time + 300) * 1000 <= session.closeAt!.getTime());
  if (!bars.length || !areChartBarsValid(bars) || bars[0].time * 1000 !== session.openAt!.getTime() || bars.some((b, i) => i > 0 && b.time - bars[i - 1].time !== 300)) throw new Error(`Missing, invalid or non-contiguous ${label} 5m session bars`);
  return bars;
}
function priorDaily(input: Bar[], date: string, required: number, label: string): Bar[] {
  const bars = input.filter(b => dateKey(b.time) < date);
  if (bars.length < required || !areChartBarsValid(bars) || bars.some((b, i) => i > 0 && dateKey(b.time) <= dateKey(bars[i - 1].time))) throw new Error(`Missing or invalid prior ${label} daily history (need ${required} bars)`);
  return bars;
}

export function buildV2ChartSignalDayReplay(input: V2ChartSignalDayReplayInput): V2ChartSignalDayReplayResult {
  const profile = validateProfile(input.profile);
  const symbol = normalizeTsxSymbol(input.symbol);
  if (!/^\d+(?:\.\d+)?$/.test(input.initialBalance) || !new Decimal(input.initialBalance).gt(0)) throw new Error("Balance must be a positive decimal string");
  const slippage = input.slippageBps ?? 5;
  if (!Number.isFinite(slippage) || slippage < 0 || slippage >= 10_000) throw new Error("Invalid slippageBps");
  if (profile.autonomous.entryInterval !== "5m" || profile.observation.barIntervalMinutes !== 5) throw new Error("Replay supports only 5m profiles");
  // Production's bar machine has fixed Bar 1/2/3/4/5 dispatch despite a wider schema.
  if (profile.observation.barStateMachine.baseWindowBars !== 3 || profile.observation.barStateMachine.maxExtensions > 2) throw new Error("Replay supports a 3-bar base window and at most 2 extensions");
  const session = replaySession(input.date, profile);
  const bars = sessionBars(input.intradayBars, session, "symbol");
  const benchmark = sessionBars(input.benchmarkBars, session, "benchmark");
  if (benchmark.at(-1)!.time < bars.at(-1)!.time) throw new Error("Missing benchmark coverage");
  const daily = priorDaily(input.dailyBars, input.date, profile.mandate.requiredDailyBars, "symbol");
  const gap = classifyGap({ todayOpen: bars[0].open, priorClose: daily.at(-1)!.close });
  priorDaily(input.benchmarkDailyBars, input.date, Math.max(profile.mandate.requiredDailyBars, profile.scanners.regime.emaLongPeriod), "benchmark");
  // Only the schema tag is projected: all shared risk/quality values remain user supplied.
  const sharedProfile = TradingProfileSnapshotSchema.parse({ ...profile, schemaVersion: "trading-profile.v1" });
  const initial = new Decimal(input.initialBalance);
  let cash = initial;
  let realized = new Decimal(0);
  let commissions = new Decimal(0);
  let peak = initial;
  let consecutiveLosses = 0;
  let rejected = 0;
  const trades: V2ReplayTrade[] = [];
  const timeline: V2ReplayTimelineRow[] = [];
  type Pending = { signal: TradeCandidateSignal; stop: number; target: number; score: number; triggerClose: number; triggerTime: number };
  let pending: Pending | null = null;
  let position: { trade: V2ReplayTrade; entryIndex: number; trigger: number; mfe: number; mae: number; extensions: number } | null = null;
  const fee = (qty: Decimal) => Decimal.max(new Decimal(String(profile.risk.commissionMin ?? 0)), qty.mul(String(profile.risk.commissionPerShare ?? 0))).toDecimalPlaces(4);
  const slip = (price: number, buy: boolean) => new Decimal(String(price)).mul(new Decimal(1).plus(new Decimal(String(slippage)).div(10_000).mul(buy ? 1 : -1))).toDecimalPlaces(8);
  const quoteFor = (visible: Bar[], price: number, asOf: Date): Quote => {
    const last = visible.at(-1)!;
    const spread = input.spreads?.find(s => s.time === last.time);
    return { symbol, shortName: symbol, longName: symbol, price, previousClose: daily.at(-1)!.close, change: price - daily.at(-1)!.close, changePercent: (price / daily.at(-1)!.close - 1) * 100,
      open: bars[0].open, high: Math.max(...visible.map(b => b.high)), low: Math.min(...visible.map(b => b.low)), volume: visible.reduce((s, b) => s + b.volume, 0),
      bidPrice: spread?.bid, askPrice: spread?.ask, currency: "CAD", exchange: "TOR", exchangeName: "Toronto", marketState: "REGULAR", instrumentType: "EQUITY", updatedAt: asOf.toISOString() };
  };
  const lockReasons = (): string[] => {
    const reasons: string[] = [];
    if (realized.lte(initial.mul(String(profile.risk.maxDailyLossPct)).div(-100))) reasons.push("DAILY_LOSS_HALTED");
    if (profile.risk.consecutiveLossLockCount > 0 && consecutiveLosses >= profile.risk.consecutiveLossLockCount) reasons.push("CONSECUTIVE_LOSS_HALTED");
    return reasons;
  };
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const visible = bars.slice(0, i + 1);
    const asOf = new Date((bar.time + 300) * 1000);
    const proxy = benchmark.filter(b => b.time <= bar.time);
    const config = profile.scanners.regime;
    const regime = proxy.length >= config.minBarsForClassification ? classifyMarketRegime(buildMarketRegimeInputFromBars({ bars: proxy, emaShortPeriod: config.emaShortPeriod, emaLongPeriod: config.emaLongPeriod, negativeSessionChangePct: config.negativeSessionChangePct })) : null;
    let decision: V2ReplayTimelineRow["decision"] = position ? "HOLD" : "NO_SIGNAL";
    let reasons: string[] = [];
    let signalId: string | null = null;
    let score: number | null = null;
    if (pending) {
      const order: Pending = pending;
      pending = null;
      signalId = order.signal.id;
      score = order.score;
      const entry = slip(bar.open, true);
      reasons = lockReasons();
      if (bar.time !== order.triggerTime + 300 || bar.time * 1000 >= session.forcedExitAt!.getTime()) reasons.push("ENTRY_EXPIRED");
      if (entry.lte(order.stop) || entry.gte(order.target)) reasons.push("FILL_OUTSIDE_BRACKET");
      if (!reasons.length) {
        const riskProfile = { ...sharedProfile, risk: { ...sharedProfile.risk, riskPerTradePct: Math.min(profile.risk.riskPerTradePct, new Decimal(String(profile.risk.absoluteRiskPerTradeCad)).div(cash).mul(100).toNumber()) } };
        const risk = evaluateRiskDecision({
          candidate: { analysisId: "replay", userId: "replay", accountId: "replay", symbol, strategyVersion: "v2", profileVersionId: profile.profileVersionId, barTime: iso(order.triggerTime), qualityPassed: true, score: order.score },
          account: { id: "replay", currency: "CAD", equity: money(cash), cashAvailable: money(cash) },
          proposedTrade: { symbol, direction: "long", entryPrice: entry.toFixed(8), stopPrice: String(order.stop), targetPrice: String(order.target), latestPrice: String(order.triggerClose), estimatedSlippageBps: slippage },
          portfolio: { openPositionCount: 0, openRiskAmount: "0", grossExposureAmount: "0", symbolExposureAmount: "0", sectorExposureAmount: "0", dayRealizedPnl: money(realized), currentDrawdownPct: Decimal.max(peak.minus(cash).div(peak).mul(100), 0).toNumber(), consecutiveLosses: 0 },
          liquidity: { averageDailyVolumeShares: evaluateChartDailyLiquidity({ dailyBars: daily, asOf, profile: sharedProfile }).evidence.advShares ?? 0 }, controls: { killSwitchActive: false, inputsStale: false }, profile: riskProfile, asOf: iso(bar.time),
        });
        if (risk.outcome === "REJECT") reasons.push(...risk.reasonCodes);
        else {
          // At the open only the trigger prefix is complete. Recheck bracket
          // quality at the fill price without exposing the fill candle's OHLCV.
          const completed = bars.slice(0, i);
          const fillTime = new Date(bar.time * 1000);
          const fillQuality = evaluateChartSignalQuality({ executionContext: "PAPER", signal: order.signal, quote: quoteFor(completed, entry.toNumber(), fillTime), bars: completed, dailyBars: daily, entryPrice: entry.toNumber(), stopPrice: order.stop, targetPrice: order.target, asOf: fillTime, profile: sharedProfile, minBars: CHART_ATR_MIN_BARS, entryInterval: "5m" });
          reasons.push(...fillQuality.rejectedReasons);
          if (!reasons.length) {
            let qty = new Decimal(risk.approvedQty);
            // Reserve commissions before buying; risk evaluator sizes gross notional only.
            qty = Decimal.min(qty, Decimal.max(cash.minus(String(profile.risk.commissionMin ?? 0)), 0).div(entry.plus(String(profile.risk.commissionPerShare ?? 0))).floor());
            if (qty.lte(0)) reasons.push("QUANTITY_ROUNDS_TO_ZERO_AFTER_FEES");
            else {
              const entryFee = fee(qty);
              cash = cash.minus(entry.mul(qty)).minus(entryFee);
              commissions = commissions.plus(entryFee);
              const trade: V2ReplayTrade = { id: `replay-${trades.length + 1}`, symbol, signal: order.signal.id, signalAt: iso(order.triggerTime + 300), entryAt: iso(bar.time), entryPrice: entry.toFixed(8), quantity: qty.toFixed(0), stopPrice: String(order.stop), targetPrice: String(order.target), entryCommission: money(entryFee), exitAt: null, exitTiming: null, exitPrice: null, exitReason: null, exitCommission: null, realizedPnl: null };
              trades.push(trade);
              position = { trade, entryIndex: i, trigger: order.triggerClose, mfe: 0, mae: 0, extensions: 0 };
              decision = "ENTERED";
            }
          }
        }
      }
      if (reasons.length) { decision = "REJECTED"; rejected++; }
    }
    if (position) {
      const p = position;
      const entry = Number(p.trade.entryPrice), stop = Number(p.trade.stopPrice), target = Number(p.trade.targetPrice);
      // Excursions are dimensionless R-multiples, matching TradeStateSnapshot.
      // The entry candle is Bar 1; the trigger candle is never included in MFE/MAE.
      const r = entry - stop;
      p.mfe = Math.max(p.mfe, (bar.high - entry) / r);
      p.mae = Math.max(p.mae, (entry - bar.low) / r);
      const action = decideBarAction({ currentBar: bar, previousBar: bars[i - 1] ?? null, tradeState: { entryFillPrice: entry, stopPrice: stop, targetPrice: target, invalidationLevel: stop, triggerLevel: p.trigger, mfeInR: p.mfe, maeInR: p.mae, extensionsUsed: p.extensions, currentBarIndex: i - p.entryIndex + 1, vwap: calculateVwapFromBars(visible), setupRequiresVwapSupport: p.trade.signal === "vwap_reclaim" }, externalExits: { protectiveStopFired: bar.low <= stop, targetReached: bar.high >= target, endOfDayForced: asOf.getTime() >= session.forcedExitAt!.getTime() }, triggerReversed: false, config: profile.observation.barStateMachine });
      if (action.kind === "EXTEND") p.extensions = action.newExtensionsUsed;
      if (action.kind === "EXIT") {
        // Stop wins ambiguous candles. A gap below stop fills at open; target is a limit (no favorable gap improvement).
        const exit = action.exitReason === "TARGET_REACHED" ? new Decimal(String(target)) : slip(action.exitReason === "PROTECTIVE_STOP_EXECUTED" ? Math.min(bar.open, stop) : bar.close, false);
        const qty = new Decimal(p.trade.quantity), exitFee = fee(qty);
        const pnl = exit.minus(p.trade.entryPrice).mul(qty).minus(p.trade.entryCommission).minus(exitFee);
        cash = cash.plus(exit.mul(qty)).minus(exitFee);
        realized = realized.plus(pnl);
        commissions = commissions.plus(exitFee);
        consecutiveLosses = pnl.lt(0) ? consecutiveLosses + 1 : 0;
        const bracketExit = action.exitReason === "PROTECTIVE_STOP_EXECUTED" || action.exitReason === "TARGET_REACHED";
        const atOpen = action.exitReason === "PROTECTIVE_STOP_EXECUTED" ? bar.open <= stop : action.exitReason === "TARGET_REACHED" && bar.open >= target;
        const exitTiming: V2ReplayTrade["exitTiming"] = atOpen ? "BAR_OPEN" : bracketExit ? "INTRABAR_UNKNOWN" : "BAR_CLOSE";
        Object.assign(p.trade, { exitAt: atOpen ? iso(bar.time) : asOf.toISOString(), exitTiming, exitPrice: exit.toFixed(8), exitReason: action.exitReason, exitCommission: money(exitFee), realizedPnl: money(pnl) });
        position = null;
        decision = "EXITED";
        reasons.push(action.exitReason);
      }
    }
    // Never re-enter on an exit candle, nor evaluate entry on a fill candle.
    if (!position && decision === "NO_SIGNAL") {
      const signals = input.detectSignals ? input.detectSignals(visible.map(b => ({ ...b }))) : detectTradeCandidateSignals(visible, { activeLastBar: false });
      const selected = selectChartEntrySignal(signals, visible, { vetoOutSignalBarsAhead: 0 });
      if (selected.action === "SELECTED") {
        const signal = selected.signal;
        signalId = signal.id;
        const quote = quoteFor(visible, bar.close, asOf);
        const features = buildV2ScoreInput(signal, visible, quote);
        score = computeMomentumScore(features).total;
        const atr = calculateChartAtr14(visible) ?? 0;
        const distance = Math.max(atr, bar.close * profile.quality.minStopBps / 10_000);
        const stop = new Decimal(String(bar.close)).minus(String(distance)).toDecimalPlaces(8).toNumber();
        const target = new Decimal(String(bar.close)).plus(new Decimal(String(distance)).mul(2)).toDecimalPlaces(8).toNumber();
        reasons = lockReasons();
        if (!regime) reasons.push("REGIME_HISTORY_INSUFFICIENT");
        if (regime) {
          const gate = decideV2Entry({ accountId: "replay", symbol, asOf, profile, scoreInput: features, regime, todayOpen: bars[0].open, priorClose: daily.at(-1)!.close, corpActionEvents: input.corpActionEvents ?? [], killSwitchActive: reasons.length > 0, recordRejection: false, setup: signal.id, barTime: new Date(bar.time * 1000), planInput: {} as never });
          if (gate.outcome === "REJECTED") reasons.push(gate.reasonCode);
        }
        const quality = evaluateChartSignalQuality({ executionContext: "PAPER", signal, quote, bars: visible, dailyBars: daily, entryPrice: bar.close, stopPrice: stop, targetPrice: target, asOf, profile: sharedProfile, minBars: CHART_ATR_MIN_BARS, entryInterval: "5m" });
        reasons.push(...quality.rejectedReasons);
        if (reasons.length) { decision = "REJECTED"; rejected++; }
        else { pending = { signal, stop, target, score, triggerClose: bar.close, triggerTime: bar.time }; decision = "ENTRY_PENDING"; }
      }
    }
    const value = position ? new Decimal(position.trade.quantity).mul(String(bar.close)) : new Decimal(0);
    const equity = cash.plus(value);
    peak = Decimal.max(peak, equity);
    const unrealized = position ? value.minus(new Decimal(position.trade.quantity).mul(position.trade.entryPrice)).minus(position.trade.entryCommission) : new Decimal(0);
    timeline.push({ barTime: iso(bar.time), asOf: asOf.toISOString(), visibleBars: visible.length, benchmarkVisibleBars: proxy.length, regime, gapBand: gap.band, gapPct: gap.gapPct, signal: signalId, score, decision, reasons: [...new Set(reasons)], cash: money(cash), equity: money(equity), realizedPnl: money(realized), unrealizedPnl: money(unrealized) });
  }
  const last = timeline.at(-1)!;
  const closed = trades.filter(t => t.realizedPnl !== null);
  return {
    run: { mode: "V2_HISTORICAL_CHART_REPLAY", profileVersionId: profile.profileVersionId, symbol, benchmarkSymbol: profile.scanners.regime.proxySymbols[0], date: input.date, interval: "5m", initialBalance: money(initial) },
    summary: { barsProcessed: bars.length, trades: trades.length, closedTrades: closed.length, wins: closed.filter(t => new Decimal(t.realizedPnl!).gt(0)).length, losses: closed.filter(t => new Decimal(t.realizedPnl!).lt(0)).length, rejectedEntries: rejected, endingCash: last.cash, endingEquity: last.equity, realizedPnl: last.realizedPnl, unrealizedPnl: last.unrealizedPnl, commissions: money(commissions), pendingEntry: pending !== null },
    timeline, trades,
    assumptions: [
      "Historical research simulator, not production parity. Single .TO TSX symbol, CAD cash account, whole shares, no DB or live quotes. Pure-core symbol and benchmark fixtures are caller-trusted and assumed CAD/Toronto; the CLI validates provider metadata for all four bar responses before replay. No currency conversion is performed.",
      "Bar timestamps denote opens. Detection/score/quality/regime use completed prefixes only; orders fill at the next contiguous bar open, with risk re-evaluated there. Entries retain the actual next-open timestamp even if they exit that candle. Opening-gap exits have BAR_OPEN timestamps; close decisions use BAR_CLOSE; other bracket touches use INTRABAR_UNKNOWN with exitAt equal to observation close, not exact intrabar execution time.",
      "ATR-based stop (one ATR or minimum stop bps) and fixed 2R target, not a structural production plan. Production v2 bar state machine handles subsequent closes; no partial runners, chart-out exits or profit-protection overlays.",
      "Stop wins when stop and target both touch; stop gaps fill at worse open, targets at limit, market buys/sells use adverse slippage. No partial fills, queue, tick rounding or intrabar path reconstruction.",
      `Market-fill slippage assumed ${slippage} bps. Commissions use profile per-share/minimum values per fill; fees reduce buying power and net PnL.`,
      "Missing historical spread remains missing for production quality policy; production score builder assumes 8 bps when absent. Supplied spread fixtures are trusted historical observations.",
      "Corporate actions are NOT fetched or inferred from adjusted candles. Absent fixtures assume no known events; supplied events must have been known at session open. No split/dividend accounting or halt simulation.",
      "Shared score builder preserves the production runner's ATR fraction (ATR / price), while computeMomentumScore compares percentage-point thresholds (e.g. 0.35). This inherited mismatch can reject otherwise realistic candles as SCORE_INELIGIBLE; replay does not normalize or bypass it. Production score features retain placeholder structure booleans and 0.4% participation estimate. Shared v1 risk evaluator is explicitly projected from validated v2 values; replay adds v2 absolute-risk cap and configurable consecutive-loss lock (zero disables it).",
      "Regime uses only the first configured benchmark, session 5m EMA/VWAP and first six visible bars for opening range. Prior benchmark daily history is required but not mixed into intraday EMAs. No proxy fallback.",
      "Production decision retains its built-in gap thresholds and elevated-gap logic; replay does not claim every profile knob is honored by production modules.",
      "Only prior Toronto trading dates enter daily history. Partial contiguous sessions are allowed; no synthetic end-of-input liquidation. Open positions/pending orders remain explicit in results.",
    ],
  };
}

export async function runV2ChartSignalReplayFromCli(
  args: { profile: string; symbol: string; date: string; balance: string },
  deps: { getBarsForPeriod(symbol: string, interval: string, period1: number, period2: number): Promise<{ bars: Bar[]; meta: BarMeta }>; now?: Date; cwd?: string },
): Promise<V2ChartSignalDayReplayResult> {
  const profile = resolveV2ReplayProfile(args.profile, deps.cwd);
  const session = replaySession(args.date, profile);
  const now = deps.now ?? new Date();
  if (!Number.isFinite(now.getTime()) || session.closeAt!.getTime() > now.getTime()) throw new Error("Replay requires a completed historical session");
  const symbol = normalizeTsxSymbol(args.symbol);
  const benchmark = profile.scanners.regime.proxySymbols[0].trim().toUpperCase();
  const start = Math.floor(session.openAt!.getTime() / 1000), end = Math.floor(session.closeAt!.getTime() / 1000);
  const historyDays = Math.max(120, Math.max(profile.mandate.requiredDailyBars, profile.scanners.regime.emaLongPeriod) * 3);
  const dailyStart = start - historyDays * 86_400;
  const [intraday, daily, proxy, proxyDaily] = await Promise.all([
    deps.getBarsForPeriod(symbol, "5m", start, end), deps.getBarsForPeriod(symbol, "1d", dailyStart, start),
    deps.getBarsForPeriod(benchmark, "5m", start, end), deps.getBarsForPeriod(benchmark, "1d", dailyStart, start),
  ]);
  validateReplayBarMeta(intraday.meta, symbol, "5m");
  validateReplayBarMeta(daily.meta, symbol, "1d");
  validateReplayBarMeta(proxy.meta, benchmark, "5m");
  validateReplayBarMeta(proxyDaily.meta, benchmark, "1d");
  return buildV2ChartSignalDayReplay({ profile, symbol, date: args.date, initialBalance: args.balance, intradayBars: intraday.bars, dailyBars: daily.bars, benchmarkBars: proxy.bars, benchmarkDailyBars: proxyDaily.bars });
}
