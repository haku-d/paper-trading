import { Decimal } from "@prisma/client/runtime/library";
import type { Bar, Quote } from "@/lib/market-data/types";
import type { TradingProfileSnapshotV2 } from "./trading-profile";
import {
  captureQualityEvidence, evaluateV2ReplayTrigger, normalizeTsxSymbol, priorDaily,
  replaySession, sessionBars, validateProfile, validateTargetPolicy,
  type V2ChartSignalDayReplayInput, type V2ChartSignalDayReplayResult,
  type V2ReplayTimelineRow, type V2ReplayTrade,
} from "./v2-chart-signal-day-replay";
import { areChartBarsValid } from "./chart-market-snapshot";
import { evaluateChartDailyLiquidity } from "./chart-daily-liquidity";
import { evaluateChartSignalQuality, selectChartEntrySignal } from "./chart-signal-entry";
import { CHART_ATR_MIN_BARS } from "./chart-entry-volatility";
import { detectTradeCandidateSignals, type TradeCandidateSignal } from "./trade-candidate-markers";
import {
  buildMarketRegimeInputFromBars, classifyMarketRegime, calculateVwapFromBars,
  type MarketRegimeDecision,
} from "./market-regime";
import { evaluateRiskDecision } from "./risk-evaluation";
import { decideBarAction } from "./bar-state-machine";
import { CORP_ACTION_TYPES } from "./corp-action-gate";

export interface V2SharedAccountReplayInput {
  profile: TradingProfileSnapshotV2;
  initialBalance: string;
  slippageBps?: number;
  targetR?: 2 | 2.25;
  sessions: Array<{
    date: string;
    benchmarkBars: Bar[];
    benchmarkDailyBars: Bar[];
    symbols: Array<Pick<V2ChartSignalDayReplayInput,
      "symbol" | "intradayBars" | "dailyBars" | "spreads" | "corpActionEvents" | "detectSignals">>;
  }>;
}

export interface V2SharedAccountReplayEvent {
  symbol: string;
  decision: V2ReplayTimelineRow["decision"];
  signal?: string | null;
  score?: number | null;
  regime?: MarketRegimeDecision | null;
  reasons: string[];
  evidence?: V2ReplayTimelineRow["evidence"];
}

export interface V2SharedAccountReplayTimelineRow {
  date: string;
  asOf: string;
  phase: "OPEN" | "CLOSE";
  cash: string;
  equity: string;
  peakEquity: string;
  drawdownPct: number;
  dailyLossPct: number;
  openRiskAmount: string;
  grossExposureAmount: string;
  openPositions: number;
  pendingEntries: number;
  entriesHalted: boolean;
  reasons: string[];
  events: V2SharedAccountReplayEvent[];
}

export interface V2SharedAccountReplayResult {
  run: Omit<V2ChartSignalDayReplayResult["run"], "mode" | "symbol" | "date"> & {
    mode: "V2_SHARED_ACCOUNT_REPLAY";
    dates: string[];
    symbols: string[];
  };
  summary: Omit<V2ChartSignalDayReplayResult["summary"], "pendingEntry"> & {
    maxDrawdownPct: number;
    openPositions: number;
    pendingEntries: number;
  };
  trades: V2ReplayTrade[];
  timeline: V2SharedAccountReplayTimelineRow[];
  assumptions: string[];
}

type SymbolInput = V2SharedAccountReplayInput["sessions"][number]["symbols"][number];
type Pending = {
  symbol: string; signal: TradeCandidateSignal; score: number;
  stop: number; target: number; triggerClose: number; triggerTime: number;
  qty: Decimal; cash: Decimal; risk: Decimal; exposure: Decimal;
};
type Position = {
  trade: V2ReplayTrade; entryTime: number; trigger: number;
  mfe: number; mae: number; extensions: number;
};
const money = (value: Decimal) => value.toFixed(4);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const rank = (a: Pick<Pending, "score" | "symbol" | "signal" | "triggerTime">, b: Pick<Pending, "score" | "symbol" | "signal" | "triggerTime">) =>
  b.score - a.score || compareText(a.symbol, b.symbol) || compareText(a.signal.id, b.signal.id) || a.triggerTime - b.triggerTime;

/** Pure historical coordinator. Fixtures are caller-trusted CAD/XTSE observations. */
export function buildV2SharedAccountReplay(input: V2SharedAccountReplayInput): V2SharedAccountReplayResult {
  const profile = validateProfile(input.profile);
  const targetR = input.targetR ?? 2;
  validateTargetPolicy(profile, targetR);
  const slippage = input.slippageBps ?? 5;
  if (!Number.isFinite(slippage) || slippage < 0 || slippage >= 10_000) throw new Error("Invalid slippageBps");
  if (!/^\d+(?:\.\d+)?$/.test(input.initialBalance) || !new Decimal(input.initialBalance).gt(0)) throw new Error("Balance must be a positive decimal string");
  if (profile.autonomous.entryInterval !== "5m" || profile.observation.barIntervalMinutes !== 5) throw new Error("Replay supports only 5m profiles");
  if (profile.observation.barStateMachine.baseWindowBars !== 3 || profile.observation.barStateMachine.maxExtensions > 2) throw new Error("Replay supports a 3-bar base window and at most 2 extensions");
  if (!input.sessions.length) throw new Error("Replay requires at least one complete session");

  // Validate all sessions before evolving the account; never sort caller-owned arrays.
  const dates = new Set<string>();
  const sessions = [...input.sessions].sort((a, b) => compareText(a.date, b.date)).map(raw => {
    if (dates.has(raw.date)) throw new Error(`Duplicate session date: ${raw.date}`);
    dates.add(raw.date);
    const calendar = replaySession(raw.date, profile);
    const complete = (bars: Bar[], label: string) => {
      if (!areChartBarsValid(bars)) throw new Error(`Invalid ${label} bar history: invalid OHLCV or unordered/duplicate timestamps`);
      const selected = sessionBars(bars, calendar, label).map(b => ({ ...b }));
      if ((selected.at(-1)!.time + 300) * 1000 !== calendar.closeAt!.getTime()) throw new Error(`Incomplete ${label} session: ${raw.date}`);
      return selected;
    };
    const benchmark = complete(raw.benchmarkBars, "benchmark");
    if (!areChartBarsValid(raw.benchmarkDailyBars)) throw new Error("Invalid benchmark daily history");
    priorDaily(raw.benchmarkDailyBars, raw.date, Math.max(profile.mandate.requiredDailyBars, profile.scanners.regime.emaLongPeriod), "benchmark");
    const symbols = raw.symbols.map(source => {
      const symbol = normalizeTsxSymbol(source.symbol);
      const bars = complete(source.intradayBars, symbol);
      if (bars.length !== benchmark.length || bars.some((b, i) => b.time !== benchmark[i].time)) throw new Error(`Unaligned ${symbol} session`);
      if (!areChartBarsValid(source.dailyBars)) throw new Error(`Invalid ${symbol} daily history`);
      const daily = priorDaily(source.dailyBars, raw.date, profile.mandate.requiredDailyBars, symbol).map(b => ({ ...b }));
      const corpActionEvents = structuredClone(source.corpActionEvents ?? []).map(event => {
        if (!CORP_ACTION_TYPES.includes(event.type) || !(event.eventDate instanceof Date) || !Number.isFinite(event.eventDate.getTime()) ||
          (event.resolutionDate !== null && (!(event.resolutionDate instanceof Date) || !Number.isFinite(event.resolutionDate.getTime())))) {
          throw new Error(`Invalid corporate-action fixture for ${symbol}`);
        }
        return { ...event, symbol: event.symbol.trim().toUpperCase() };
      });
      return { ...source, symbol, bars, daily, spreads: source.spreads?.map(s => ({ ...s })), corpActionEvents };
    }).sort((a, b) => compareText(a.symbol, b.symbol));
    if (!symbols.length || new Set(symbols.map(s => s.symbol)).size !== symbols.length) throw new Error("Session requires unique normalized symbols");
    return { date: raw.date, calendar, benchmark, symbols };
  });

  const initial = new Decimal(input.initialBalance);
  let cash = initial, realized = new Decimal(0), commissions = new Decimal(0), peak = initial;
  let baseline = initial, maxDrawdown = 0, consecutiveLosses = 0, rejected = 0;
  let dailyHalted = false, drawdownHalted = false, streakHalted = false;
  const positions = new Map<string, Position>();
  const pending = new Map<string, Pending>();
  const marks = new Map<string, number>();
  const trades: V2ReplayTrade[] = [];
  const timeline: V2SharedAccountReplayTimelineRow[] = [];
  const commissionMin = profile.risk.commissionMin ?? 0;
  const perShare = profile.risk.commissionPerShare ?? 0;
  const fee = (qty: Decimal) => Decimal.max(new Decimal(String(commissionMin)), qty.mul(String(perShare))).toDecimalPlaces(4);
  const slip = (price: number, buy: boolean) => new Decimal(String(price)).mul(new Decimal(1).plus(new Decimal(String(slippage)).div(10_000).mul(buy ? 1 : -1))).toDecimalPlaces(8);
  const equity = () => [...positions.values()].reduce((sum, p) => sum.plus(new Decimal(p.trade.quantity).mul(String(marks.get(p.trade.symbol)!))), cash);
  const drawdown = () => Decimal.max(peak.minus(equity()).div(peak).mul(100), 0).toNumber();
  const dailyLoss = () => Decimal.max(baseline.minus(equity()).div(baseline).mul(100), 0).toNumber();
  const lockReasons = () => [
    ...(dailyHalted ? ["DAILY_LOSS_HALTED"] : []),
    ...(drawdownHalted ? ["DRAWDOWN_HALTED"] : []),
    ...(streakHalted ? ["CONSECUTIVE_LOSS_HALTED"] : []),
  ];
  const updateLocks = () => {
    peak = Decimal.max(peak, equity());
    maxDrawdown = Math.max(maxDrawdown, drawdown());
    dailyHalted ||= dailyLoss() >= profile.risk.maxDailyLossPct;
    drawdownHalted ||= drawdown() >= profile.risk.maxDrawdownPct;
    streakHalted ||= profile.risk.consecutiveLossLockCount > 0 && consecutiveLosses >= profile.risk.consecutiveLossLockCount;
  };
  const capacity = (exclude?: string) => {
    let risk = new Decimal(0), gross = new Decimal(0), reservedCash = new Decimal(0), count = 0;
    for (const p of positions.values()) {
      const qty = new Decimal(p.trade.quantity);
      risk = risk.plus(qty.mul(new Decimal(p.trade.entryPrice).minus(p.trade.stopPrice)));
      gross = gross.plus(qty.mul(String(marks.get(p.trade.symbol)!)));
      count++;
    }
    for (const order of pending.values()) if (order.symbol !== exclude) {
      risk = risk.plus(order.risk); gross = gross.plus(order.exposure);
      reservedCash = reservedCash.plus(order.cash); count++;
    }
    return { risk, gross, available: Decimal.max(cash.minus(reservedCash), 0), count };
  };
  const riskFor = (order: Pick<Pending, "symbol" | "signal" | "score" | "stop" | "target" | "triggerClose" | "triggerTime">,
    entry: Decimal, daily: Bar[], asOf: Date, fixedQty?: Decimal, riskEquity = equity()) => {
    const state = capacity(order.symbol);
    return evaluateRiskDecision({
      candidate: { analysisId: "replay", userId: "replay", accountId: "replay", symbol: order.symbol, strategyVersion: "v2", profileVersionId: profile.profileVersionId, barTime: iso(order.triggerTime), qualityPassed: true, score: order.score },
      account: { id: "replay", currency: "CAD", equity: riskEquity.toFixed(), cashAvailable: state.available.toFixed() },
      proposedTrade: { symbol: order.symbol, direction: "long", entryPrice: entry.toFixed(8), stopPrice: String(order.stop), targetPrice: String(order.target), latestPrice: String(order.triggerClose), estimatedSlippageBps: slippage },
      portfolio: { openPositionCount: state.count, openRiskAmount: state.risk.toFixed(), grossExposureAmount: state.gross.toFixed(), symbolExposureAmount: "0", sectorExposureAmount: state.gross.toFixed(),
        // Admission uses actual pre-fill drawdown. Cost-induced halts latch after
        // an admitted fill; projected equity changes sizing caps, not halt timing.
        // Marked session loss and the configurable streak lock stay coordinator-owned.
        dayRealizedPnl: "0", currentDrawdownPct: drawdown(), consecutiveLosses: 0 },
      liquidity: { averageDailyVolumeShares: evaluateChartDailyLiquidity({ dailyBars: daily, asOf, profile }).evidence.advShares ?? 0 },
      controls: { killSwitchActive: lockReasons().length > 0, inputsStale: false }, profile, asOf: asOf.toISOString(),
    }, fixedQty?.toFixed(0));
  };
  const affordableQty = (qty: Decimal, entry: Decimal, available: Decimal) => {
    // Bound by the rounded charge, not an unrounded fee estimate. At a half-unit
    // tie the final shortfall check applies the actual Decimal rounding policy.
    const roundedMinimum = new Decimal(String(commissionMin)).toDecimalPlaces(4);
    qty = Decimal.min(qty, Decimal.max(available.minus(roundedMinimum), 0).div(entry).floor(), available.plus("0.00005").div(entry.plus(String(perShare))).floor());
    const shortfall = entry.mul(qty).plus(fee(qty)).minus(available);
    return shortfall.gt(0) ? Decimal.max(qty.minus(shortfall.div(entry).ceil()), 0) : qty;
  };
  const quoteFor = (s: SymbolInput & { bars: Bar[]; daily: Bar[] }, visible: Bar[], price: number, asOf: Date): Quote => {
    const spread = s.spreads?.find(v => v.time === visible.at(-1)!.time);
    const prior = s.daily.at(-1)!.close;
    return { symbol: s.symbol, shortName: s.symbol, longName: s.symbol, price, previousClose: prior, change: price - prior, changePercent: (price / prior - 1) * 100,
      open: s.bars[0].open, high: Math.max(...visible.map(b => b.high)), low: Math.min(...visible.map(b => b.low)), volume: visible.reduce((sum, b) => sum + b.volume, 0),
      bidPrice: spread?.bid, askPrice: spread?.ask, currency: "CAD", exchange: "TOR", exchangeName: "Toronto", marketState: "REGULAR", instrumentType: "EQUITY", updatedAt: asOf.toISOString() };
  };
  const exitPosition = (p: Position, exit: Decimal, at: number, timing: V2ReplayTrade["exitTiming"], reason: string) => {
    const qty = new Decimal(p.trade.quantity), exitFee = fee(qty);
    const pnl = exit.minus(p.trade.entryPrice).mul(qty).minus(p.trade.entryCommission).minus(exitFee);
    cash = cash.plus(exit.mul(qty)).minus(exitFee);
    if (cash.lt(0)) throw new Error("Replay exit affordability invariant violated: sale proceeds and cash cannot cover the actual fee");
    realized = realized.plus(pnl); commissions = commissions.plus(exitFee);
    consecutiveLosses = pnl.lt(0) ? consecutiveLosses + 1 : 0;
    streakHalted ||= profile.risk.consecutiveLossLockCount > 0 && consecutiveLosses >= profile.risk.consecutiveLossLockCount;
    Object.assign(p.trade, { exitAt: iso(at), exitTiming: timing, exitPrice: exit.toFixed(8), exitReason: reason, exitCommission: money(exitFee), realizedPnl: money(pnl) });
    positions.delete(p.trade.symbol);
  };
  const cancelHalted = (events: V2SharedAccountReplayEvent[]) => {
    if (!lockReasons().length) return;
    for (const order of [...pending.values()].sort(rank)) {
      events.push({ symbol: order.symbol, decision: "REJECTED", signal: order.signal.id, score: order.score, reasons: [...lockReasons(), "PENDING_ENTRY_CANCELLED"] });
      rejected++;
    }
    pending.clear();
  };
  const record = (date: string, at: number, phase: "OPEN" | "CLOSE", events: V2SharedAccountReplayEvent[]) => {
    const state = capacity();
    timeline.push({ date, asOf: iso(at), phase, cash: money(cash), equity: money(equity()), peakEquity: money(peak), drawdownPct: drawdown(), dailyLossPct: dailyLoss(),
      openRiskAmount: money(state.risk), grossExposureAmount: money(state.gross), openPositions: positions.size, pendingEntries: pending.size,
      entriesHalted: lockReasons().length > 0, reasons: lockReasons(), events });
  };

  for (const session of sessions) {
    consecutiveLosses = 0; dailyHalted = false; streakHalted = false;
    for (const s of session.symbols) marks.set(s.symbol, s.bars[0].open);
    baseline = equity();
    for (let i = 0; i < session.benchmark.length; i++) {
      const time = session.benchmark[i].time;
      const openAt = new Date(time * 1000), closeAt = new Date((time + 300) * 1000);
      const blocked = new Set<string>();
      const openEvents: V2SharedAccountReplayEvent[] = [];
      // Only opens are observed here: gap protection precedes account marks and fills.
      for (const s of session.symbols) {
        const p = positions.get(s.symbol), open = s.bars[i].open;
        if (p && (open <= Number(p.trade.stopPrice) || open >= Number(p.trade.targetPrice))) {
          const stop = open <= Number(p.trade.stopPrice);
          const reason = stop ? "PROTECTIVE_STOP_EXECUTED" : "TARGET_REACHED";
          exitPosition(p, stop ? slip(open, false) : new Decimal(p.trade.targetPrice), time, "BAR_OPEN", reason);
          openEvents.push({ symbol: s.symbol, decision: "EXITED", reasons: [reason] }); blocked.add(s.symbol);
        }
      }
      for (const s of session.symbols) marks.set(s.symbol, s.bars[i].open);
      updateLocks(); cancelHalted(openEvents);
      for (const order of [...pending.values()].sort(rank)) {
        if (!pending.has(order.symbol)) continue; // A preceding fill may have latched a halt.
        const s = session.symbols.find(s => s.symbol === order.symbol)!;
        const entry = slip(s.bars[i].open, true);
        const entryFee = fee(order.qty);
        const projectedEquity = equity().minus(entryFee).plus(order.qty.mul(new Decimal(String(s.bars[i].open)).minus(entry)));
        const reasons = lockReasons();
        if (time !== order.triggerTime + 300 || openAt >= session.calendar.forcedExitAt!) reasons.push("ENTRY_EXPIRED");
        if (entry.lte(order.stop) || entry.gte(order.target)) reasons.push("FILL_OUTSIDE_BRACKET");
        const fillRisk = entry.minus(String(order.stop)), fillReward = new Decimal(String(order.target)).minus(entry);
        const evidence: NonNullable<V2ReplayTimelineRow["evidence"]> = { phase: "NEXT_OPEN", riskDistance: fillRisk.toNumber(), rewardRisk: fillRisk.gt(0) && fillReward.gt(0) ? fillReward.div(fillRisk).toNumber() : null, entryPrice: entry.toNumber(), triggerClose: order.triggerClose, stopPrice: order.stop, targetPrice: order.target,
          targetR, minRewardRisk: profile.quality.minRewardRisk, quantity: order.qty.toNumber(), projectedEquity: projectedEquity.toFixed(), drawdownGateBasis: "PRE_FILL_MARKED_EQUITY", riskGate: "NOT_EVALUATED", qualityGate: "NOT_EVALUATED" };
        if (!reasons.length) {
          const risk = riskFor(order, entry, s.daily, openAt, order.qty, projectedEquity);
          evidence.riskGate = risk.outcome === "REJECT" ? "FAIL" : "PASS";
          if (risk.outcome === "REJECT") reasons.push(...risk.reasonCodes);
          const completed = s.bars.slice(0, i);
          const quality = evaluateChartSignalQuality({ executionContext: "PAPER", signal: order.signal, quote: quoteFor(s, completed, entry.toNumber(), openAt), bars: completed, dailyBars: s.daily,
            entryPrice: entry.toNumber(), stopPrice: order.stop, targetPrice: order.target, asOf: openAt, profile, minBars: CHART_ATR_MIN_BARS, entryInterval: "5m" });
          Object.assign(evidence, captureQualityEvidence(quality), { qualityGate: quality.passed ? "PASS" : "FAIL" });
          reasons.push(...quality.rejectedReasons);
          if (entry.mul(order.qty).plus(entryFee).gt(capacity(order.symbol).available)) reasons.push("RISK_CASH_UNAVAILABLE");
        }
        pending.delete(order.symbol); blocked.add(order.symbol);
        if (reasons.length) {
          openEvents.push({ symbol: order.symbol, decision: "REJECTED", signal: order.signal.id, score: order.score, reasons: [...new Set(reasons)], evidence }); rejected++;
        } else {
          cash = cash.minus(entry.mul(order.qty)).minus(entryFee);
          if (cash.lt(0)) throw new Error("Replay entry affordability invariant violated");
          commissions = commissions.plus(entryFee);
          const trade: V2ReplayTrade = { id: `replay-${trades.length + 1}`, symbol: order.symbol, signal: order.signal.id, signalAt: iso(order.triggerTime + 300), entryAt: iso(time), entryPrice: entry.toFixed(8), quantity: order.qty.toFixed(0),
            stopPrice: String(order.stop), targetPrice: String(order.target), entryCommission: money(entryFee), exitAt: null, exitTiming: null, exitPrice: null, exitReason: null, exitCommission: null, realizedPnl: null };
          trades.push(trade); positions.set(order.symbol, { trade, entryTime: time, trigger: order.triggerClose, mfe: 0, mae: 0, extensions: 0 });
          openEvents.push({ symbol: order.symbol, decision: "ENTERED", signal: order.signal.id, score: order.score, reasons: [], evidence });
          updateLocks(); cancelHalted(openEvents);
        }
      }
      record(session.date, time, "OPEN", openEvents);

      const closeEvents: V2SharedAccountReplayEvent[] = [];
      for (const s of session.symbols) {
        const p = positions.get(s.symbol);
        if (!p) continue;
        const bar = s.bars[i], entry = Number(p.trade.entryPrice), stop = Number(p.trade.stopPrice), target = Number(p.trade.targetPrice), r = entry - stop;
        p.mfe = Math.max(p.mfe, (bar.high - entry) / r); p.mae = Math.max(p.mae, (entry - bar.low) / r);
        const action = decideBarAction({ currentBar: bar, previousBar: s.bars[i - 1] ?? null,
          tradeState: { entryFillPrice: entry, stopPrice: stop, targetPrice: target, invalidationLevel: stop, triggerLevel: p.trigger, mfeInR: p.mfe, maeInR: p.mae, extensionsUsed: p.extensions,
            currentBarIndex: (time - p.entryTime) / 300 + 1, vwap: calculateVwapFromBars(s.bars.slice(0, i + 1)), setupRequiresVwapSupport: p.trade.signal === "vwap_reclaim" },
          externalExits: { protectiveStopFired: bar.low <= stop, targetReached: bar.high >= target, endOfDayForced: closeAt >= session.calendar.forcedExitAt! }, triggerReversed: false, config: profile.observation.barStateMachine });
        if (action.kind === "EXTEND") p.extensions = action.newExtensionsUsed;
        if (action.kind === "EXIT") {
          const reason = action.exitReason;
          const bracket = reason === "PROTECTIVE_STOP_EXECUTED" || reason === "TARGET_REACHED";
          exitPosition(p, reason === "TARGET_REACHED" ? new Decimal(String(target)) : slip(reason === "PROTECTIVE_STOP_EXECUTED" ? Math.min(bar.open, stop) : bar.close, false), time + 300, bracket ? "INTRABAR_UNKNOWN" : "BAR_CLOSE", reason);
          closeEvents.push({ symbol: s.symbol, decision: "EXITED", reasons: [reason] }); blocked.add(s.symbol);
        } else closeEvents.push({ symbol: s.symbol, decision: "HOLD", reasons: [...action.reasons] });
      }
      for (const s of session.symbols) marks.set(s.symbol, s.bars[i].close);
      updateLocks(); cancelHalted(closeEvents);
      const config = profile.scanners.regime, proxy = session.benchmark.slice(0, i + 1);
      const regime = proxy.length >= config.minBarsForClassification ? classifyMarketRegime(buildMarketRegimeInputFromBars({ bars: proxy, emaShortPeriod: config.emaShortPeriod, emaLongPeriod: config.emaLongPeriod, negativeSessionChangePct: config.negativeSessionChangePct })) : null;
      const candidates = [];
      for (const s of session.symbols) {
        if (positions.has(s.symbol) || pending.has(s.symbol) || blocked.has(s.symbol)) continue;
        const visible = s.bars.slice(0, i + 1);
        const signals = s.detectSignals ? s.detectSignals(visible.map(b => ({ ...b }))) : detectTradeCandidateSignals(visible, { activeLastBar: false });
        const selected = selectChartEntrySignal(signals, visible, { vetoOutSignalBarsAhead: 0 });
        if (selected.action !== "SELECTED") { closeEvents.push({ symbol: s.symbol, decision: "NO_SIGNAL", regime, reasons: [] }); continue; }
        const signal = structuredClone(selected.signal);
        const evaluated = evaluateV2ReplayTrigger({ profile, symbol: s.symbol, signal, visible, daily: s.daily, quote: quoteFor(s, visible, s.bars[i].close, closeAt), asOf: closeAt, regime, targetR, corpActionEvents: s.corpActionEvents, lockReasons: lockReasons() });
        candidates.push({ ...evaluated, symbol: s.symbol, signal, triggerTime: time, triggerClose: s.bars[i].close, daily: s.daily });
      }
      for (const candidate of candidates.sort(rank)) {
        const reasons = [...candidate.reasons];
        if ((time + 300) * 1000 >= session.calendar.forcedExitAt!.getTime()) reasons.push("ENTRY_EXPIRED");
        let qty = new Decimal(0);
        const entry = new Decimal(String(candidate.triggerClose));
        if (!reasons.length) {
          const risk = riskFor(candidate, entry, candidate.daily, closeAt);
          candidate.evidence.riskGate = risk.outcome === "REJECT" ? "FAIL" : "PASS";
          if (risk.outcome === "REJECT") reasons.push(...risk.reasonCodes);
          else {
            qty = affordableQty(new Decimal(risk.approvedQty), entry, capacity().available);
            if (qty.lte(0)) reasons.push("QUANTITY_ROUNDS_TO_ZERO_AFTER_FEES");
            else {
              const fixed = riskFor(candidate, entry, candidate.daily, closeAt, qty);
              if (fixed.outcome === "REJECT") reasons.push(...fixed.reasonCodes);
            }
          }
        }
        if (reasons.length) rejected++;
        else pending.set(candidate.symbol, { symbol: candidate.symbol, signal: candidate.signal, score: candidate.score, stop: candidate.stop, target: candidate.target, triggerClose: candidate.triggerClose, triggerTime: time,
          qty, cash: entry.mul(qty).plus(fee(qty)), risk: entry.minus(String(candidate.stop)).mul(qty), exposure: entry.mul(qty) });
        closeEvents.push({ symbol: candidate.symbol, decision: reasons.length ? "REJECTED" : "ENTRY_PENDING", signal: candidate.signal.id, score: candidate.score, regime, reasons: [...new Set(reasons)], evidence: { ...candidate.evidence, quantity: qty.toNumber() } });
      }
      record(session.date, time + 300, "CLOSE", closeEvents);
    }
    if (positions.size || pending.size) throw new Error("Complete-session forced-exit invariant violated");
  }
  const closed = trades.filter(t => t.realizedPnl !== null);
  return {
    run: { mode: "V2_SHARED_ACCOUNT_REPLAY", profileVersionId: profile.profileVersionId, benchmarkSymbol: profile.scanners.regime.proxySymbols[0], dates: sessions.map(s => s.date), symbols: [...new Set(sessions.flatMap(s => s.symbols.map(s => s.symbol)))].sort(compareText), interval: "5m", initialBalance: money(initial), targetR,
      exitPolicyId: targetR === 2 ? "RESEARCH_FIXED_2R" : "RESEARCH_FIXED_2_25R", costPolicy: { slippageBps: slippage, commissionMinCad: commissionMin, perShareCad: perShare, marketFillSlippage: "COMBINED_SPREAD_IMPACT_PROXY", targetFill: "EXACT_LIMIT", bracketPolicy: "TRIGGER_ANCHORED_FILL_RECHECK", realizedPnl: "NET_COSTS_ALREADY_DEDUCTED_ONCE" } },
    summary: { barsProcessed: sessions.reduce((n, s) => n + s.benchmark.length, 0), trades: trades.length, closedTrades: closed.length, wins: closed.filter(t => new Decimal(t.realizedPnl!).gt(0)).length, losses: closed.filter(t => new Decimal(t.realizedPnl!).lt(0)).length,
      rejectedEntries: rejected, endingCash: money(cash), endingEquity: money(equity()), realizedPnl: money(realized), unrealizedPnl: money(equity().minus(initial).minus(realized)), commissions: money(commissions), maxDrawdownPct: maxDrawdown, openPositions: positions.size, pendingEntries: pending.size },
    trades, timeline,
    assumptions: [
      "Historical research, not production parity; caller-trusted CAD/XTSE symbol and benchmark fixtures. No DB, network, currency conversion or activation.",
      "Complete aligned 5m sessions only, sorted chronologically; duplicate dates and normalized symbols rejected. Entries are next-open fills of fixed trigger reservations. No pyramiding or synthetic end liquidation.",
      "OPEN observes existing gap exits and marks before fills; CLOSE observes stop-first intrabar exits, marks and loss locks before ranked candidates. Score descending, normalized symbol, signal and time break ties.",
      "Unknown sectors conservatively share gross exposure. Pending orders reserve cash including rounded fees, slots, risk and exposure; fill rechecks exclude only their own reservation. Fixed-quantity percentage caps use projected post-fill marked equity after rounded entry fees and open-to-fill slippage; noncompliant quantities are rejected, never resized at fill.",
      "Drawdown admission uses actual pre-fill marked drawdown, not a hypothetical fill. An admitted fill's costs can latch daily/drawdown halts immediately afterward and cancel remaining pending entries; projected sizing does not change halt thresholds or timing.",
      "Daily loss includes marked unrealized PnL and fees against session-start marked equity. Daily and consecutive-loss halts reset once per Toronto session; drawdown halt and equity peak persist globally.",
      "Fixed trigger-anchored ATR bracket, percentage points for score ATR, actual profile quality/liquidity/risk gates, prior daily history and completed benchmark prefixes. Only the first configured benchmark is used.",
      "Market fills use adverse combined spread/impact slippage; targets fill at the exact limit with no favorable gap improvement. Commissions are max(minimum, per-share), rounded per actual fill; realized PnL is net costs deducted once.",
      "Historical spread and corporate-action fixtures are caller-trusted; absent spreads stay missing, absent events assume none known at open. No corporate-action accounting or intrabar path reconstruction.",
    ],
  };
}
