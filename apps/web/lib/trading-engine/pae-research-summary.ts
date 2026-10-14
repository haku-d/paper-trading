import { Decimal } from "@prisma/client/runtime/library";
import type { PaeResearchSessionResult, PaeResearchSummary } from "./pae-research-contracts";
import type { PaeControlSessionResult, PaeControlSummary } from "./pae-control-contracts";

const D = Decimal.clone({ precision: 128 });
const mean = (total: Decimal, count: number): string | null => count > 0 ? total.div(count.toString()).toFixed() : null;

type SummaryObservation = Omit<PaeResearchSessionResult, "baseDetection"> & { pressureObserved: boolean; levelSelected: boolean };

/** Independent opportunity statistics, not a capital-constrained portfolio replay. */
export function summarizePaeResearch(sessions: readonly PaeResearchSessionResult[]): PaeResearchSummary {
  return summarizeObservations(sessions.map(row => ({ ...row,
    pressureObserved: row.baseDetection.pressure !== null, levelSelected: row.baseDetection.base !== null })));
}

export function summarizePaeControlResearch(sessions: readonly PaeControlSessionResult[]): PaeControlSummary {
  const { pressureEvents: _pressureEvents, qualifiedBases, ...summary } = summarizeObservations(sessions.map(row => ({ ...row,
    pressureObserved: false, levelSelected: row.control.levels !== null })));
  return { ...summary, qualifiedLevelWindows: qualifiedBases };
}

function summarizeObservations(sessions: readonly SummaryObservation[]): PaeResearchSummary {
  const summary: PaeResearchSummary = {
    sessions: sessions.length, pressureEvents: 0, qualifiedBases: 0, selectedSignals: 0, plannedEntries: 0,
    executedTrades: 0, completedTrades: 0, unresolvedTrades: 0, unfilledEntries: 0, partialEntries: 0,
    dataLimitedSessions: 0, breachedTrades: 0, completedSessionCount: 0, wins: 0, losses: 0, breakevens: 0,
    completedNetPnl: "0", completedFees: "0", winRate: null, meanWin: null, meanLoss: null,
    netExpectancyCad: null, profitFactor: null, profitFactorStatus: "NO_TRADES",
    completedRTrades: 0, missingRiskDenominators: 0, netExpectancyR: null, meanHoldingSeconds: null,
    maxLosingStreak: 0, rejections: {}, bySymbol: [],
  };
  let netPnl = new D("0");
  let fees = new D("0");
  let winningPnl = new D("0");
  let losingPnl = new D("0");
  let realizedR = new D("0");
  let holdingSeconds = new D("0");
  let holdingCount = 0;
  let losingStreak = 0;
  const completedDates = new Set<string>();
  const rejections = new Map<string, number>();
  const symbols = new Map<string, { completedTrades: number; netPnl: Decimal }>();

  for (const result of sessions) {
    const { execution, entry } = result;
    if (result.pressureObserved) summary.pressureEvents++;
    if (result.levelSelected) summary.qualifiedBases++;
    if (result.signal.signal !== null) summary.selectedSignals++;
    if (entry?.status === "PLANNED") summary.plannedEntries++;
    if (result.audit.issues.length > 0 || result.stage === "MARKET_DATA_MISSING" || result.stage === "ADMISSION_DATA_ERROR"
      || execution?.status === "DATA_ERROR" || execution?.status === "INVALID_INPUT") summary.dataLimitedSessions++;
    const reason = result.reason ?? entry?.reason ?? execution?.reason;
    if (reason != null) rejections.set(reason, (rejections.get(reason) ?? 0) + 1);
    if (execution?.status === "UNFILLED") summary.unfilledEntries++;

    const ledger = execution?.ledger;
    if (!execution || !ledger || ledger.entryQuantity <= 0) continue;
    summary.executedTrades++;
    if (execution.cancelledEntryQuantity > 0) summary.partialEntries++;
    if (execution.breaches.length > 0) summary.breachedTrades++;
    if (ledger.positionQuantity !== 0) {
      summary.unresolvedTrades++;
      continue;
    }

    // A flat filled ledger remains completed even if a later execution error was reported.
    summary.completedTrades++;
    completedDates.add(result.session.sessionDate);
    const pnl = new D(ledger.realizedPnl);
    netPnl = netPnl.plus(pnl);
    fees = fees.plus(ledger.feesPaid);
    if (pnl.gt("0")) {
      summary.wins++;
      winningPnl = winningPnl.plus(pnl);
      losingStreak = 0;
    } else if (pnl.lt("0")) {
      summary.losses++;
      losingPnl = losingPnl.plus(pnl);
      losingStreak++;
      summary.maxLosingStreak = Math.max(summary.maxLosingStreak, losingStreak);
    } else {
      summary.breakevens++;
      losingStreak = 0;
    }
    if (ledger.frozenRisk !== null && new D(ledger.frozenRisk).gt("0") && ledger.realizedR !== null) {
      summary.completedRTrades++;
      realizedR = realizedR.plus(ledger.realizedR);
    }

    let entryTime: number | null = null;
    let exitTime: number | null = null;
    for (const fill of execution.fills) {
      if (fill.side === "BUY" && (entryTime === null || fill.time < entryTime)) entryTime = fill.time;
      if (fill.side === "SELL" && (exitTime === null || fill.time > exitTime)) exitTime = fill.time;
    }
    if (entryTime !== null && exitTime !== null) {
      holdingSeconds = holdingSeconds.plus(new D(exitTime.toString()).minus(entryTime.toString()));
      holdingCount++;
    }
    const symbol = result.session.symbol;
    const totals = symbols.get(symbol) ?? { completedTrades: 0, netPnl: new D("0") };
    symbols.set(symbol, { completedTrades: totals.completedTrades + 1, netPnl: totals.netPnl.plus(pnl) });
  }

  summary.completedNetPnl = netPnl.toFixed();
  summary.completedFees = fees.toFixed();
  summary.completedSessionCount = completedDates.size;
  summary.winRate = mean(new D(summary.wins.toString()), summary.completedTrades);
  summary.meanWin = mean(winningPnl, summary.wins);
  summary.meanLoss = mean(losingPnl, summary.losses);
  summary.netExpectancyCad = mean(netPnl, summary.completedTrades);
  summary.profitFactorStatus = summary.completedTrades === 0 ? "NO_TRADES" : summary.losses === 0 ? "NO_LOSSES" : "DEFINED";
  summary.profitFactor = summary.losses > 0 ? winningPnl.div(losingPnl.negated()).toFixed() : null;
  summary.missingRiskDenominators = summary.completedTrades - summary.completedRTrades;
  summary.netExpectancyR = mean(realizedR, summary.completedRTrades);
  summary.meanHoldingSeconds = mean(holdingSeconds, holdingCount);
  summary.rejections = Object.fromEntries(rejections);
  summary.bySymbol = [...symbols].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([symbol, totals]) => ({ symbol, completedTrades: totals.completedTrades, netPnl: totals.netPnl.toFixed() }));
  return summary;
}
