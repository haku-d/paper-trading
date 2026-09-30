import { prisma } from "@/lib/db";
import { journalDailyReportGenerated } from "./journal";
import type { XtseSession } from "./xtse-calendar";

export type DailyEngineReportVerdict =
  | "ACTIVE_TRADING_DAY"
  | "BAD_MARKET"
  | "ENGINE_OR_CONFIG_PROBLEM"
  | "INCONCLUSIVE";

export type DailyEngineReportJournal = {
  eventType: string;
  symbol: string | null;
  reasonCodes: unknown;
  payload: unknown;
};

export type DailyEngineReportTrade = {
  symbol: string;
  realizedPnl: string | number | { toString(): string };
};

function objectPayload(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function increment(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

function decimalString(value: number): string {
  return value.toFixed(4);
}

export function buildDailyEngineReport(input: {
  sessionDate: string;
  journals: readonly DailyEngineReportJournal[];
  trades: readonly DailyEngineReportTrade[];
}) {
  const eventCounts: Record<string, number> = {};
  const rejectionReasons: Record<string, number> = {};
  const discoveredSymbols = new Set<string>();
  let universeRefreshes = 0;
  let maxRankedCandidates = 0;

  for (const row of input.journals) {
    increment(eventCounts, row.eventType);
    if (row.symbol) discoveredSymbols.add(row.symbol);

    if (row.eventType === "UNIVERSE_SCANNED") {
      universeRefreshes += 1;
      const payload = objectPayload(row.payload);
      const symbols = stringArray(payload.symbols);
      for (const symbol of symbols) discoveredSymbols.add(symbol);
      const count = Number(payload.count);
      if (Number.isFinite(count)) maxRankedCandidates = Math.max(maxRankedCandidates, count);
    }

    if (row.eventType === "SIGNAL_REJECTED" || row.eventType === "TRADE_REJECTED") {
      for (const reason of stringArray(row.reasonCodes)) increment(rejectionReasons, reason);
    }
  }

  const signalsTriggered = eventCounts.SIGNAL_TRIGGERED ?? 0;
  const signalsRejected = eventCounts.SIGNAL_REJECTED ?? 0;
  const tradesPlanned = eventCounts.TRADE_PLANNED ?? 0;
  const tradesRejected = eventCounts.TRADE_REJECTED ?? 0;
  const ordersSubmitted = eventCounts.ORDER_SUBMITTED ?? 0;
  const ordersFilled = eventCounts.ORDER_FILLED ?? 0;
  const engineFaults = eventCounts.ENGINE_FAULT ?? 0;
  const completedTrades = input.trades.length;
  const realizedPnl = input.trades.reduce((sum, trade) => sum + Number(trade.realizedPnl), 0);
  const winners = input.trades.filter((trade) => Number(trade.realizedPnl) > 0).length;
  const losers = input.trades.filter((trade) => Number(trade.realizedPnl) < 0).length;

  let verdict: DailyEngineReportVerdict = "INCONCLUSIVE";
  const reasonCodes: string[] = [];

  if (completedTrades > 0) {
    verdict = "ACTIVE_TRADING_DAY";
    reasonCodes.push("TRADES_COMPLETED");
  } else if (universeRefreshes === 0) {
    verdict = "ENGINE_OR_CONFIG_PROBLEM";
    reasonCodes.push("NO_UNIVERSE_SCAN_RECORDED");
  } else if (maxRankedCandidates === 0) {
    verdict = "ENGINE_OR_CONFIG_PROBLEM";
    reasonCodes.push("EMPTY_AUTONOMOUS_UNIVERSE");
  } else if (engineFaults > 0) {
    verdict = "ENGINE_OR_CONFIG_PROBLEM";
    reasonCodes.push("ENGINE_FAULT_RECORDED");
  } else if (ordersSubmitted > 0 && ordersFilled === 0) {
    verdict = "ENGINE_OR_CONFIG_PROBLEM";
    reasonCodes.push("ORDERS_SUBMITTED_WITHOUT_FILLS");
  } else if (tradesPlanned > 0 && ordersSubmitted === 0) {
    verdict = "ENGINE_OR_CONFIG_PROBLEM";
    reasonCodes.push("PLANS_CREATED_WITHOUT_ORDERS");
  } else if (signalsTriggered === 0) {
    verdict = "BAD_MARKET";
    reasonCodes.push("NO_ACTIONABLE_SIGNALS");
  } else if (tradesPlanned === 0 && signalsRejected + tradesRejected > 0) {
    verdict = "BAD_MARKET";
    reasonCodes.push("ALL_SIGNALS_REJECTED");
  } else {
    reasonCodes.push("NO_COMPLETED_TRADES_WITH_INCOMPLETE_EVIDENCE");
  }

  return {
    sessionDate: input.sessionDate,
    generatedAt: new Date().toISOString(),
    diagnosis: { verdict, reasonCodes },
    funnel: {
      universeRefreshes,
      maxRankedCandidates,
      distinctSymbolsObserved: discoveredSymbols.size,
      signalsTriggered,
      signalsRejected,
      tradesPlanned,
      tradesRejected,
      ordersSubmitted,
      ordersFilled,
      completedTrades,
    },
    rejectionReasons,
    performance: {
      completedTrades,
      winners,
      losers,
      realizedPnl: decimalString(realizedPnl),
    },
  };
}

export async function generateAndJournalDailyEngineReport(input: {
  userId: string;
  accountId: string;
  session: XtseSession;
  now?: Date;
}) {
  const occurredAt = input.now ?? new Date();
  if (!input.session.openAt || !input.session.closeAt) {
    throw new Error(`Cannot generate daily engine report for non-market session ${input.session.sessionDate}`);
  }

  const [journals, trades] = await Promise.all([
    prisma.engineJournalEntry.findMany({
      where: {
        accountId: input.accountId,
        occurredAt: { gte: input.session.openAt, lte: occurredAt },
      },
      select: { eventType: true, symbol: true, reasonCodes: true, payload: true },
      orderBy: { occurredAt: "asc" },
    }),
    prisma.tradeEpisode.findMany({
      where: {
        accountId: input.accountId,
        status: "CLOSED",
        closedAt: { gte: input.session.openAt, lte: occurredAt },
      },
      select: { symbol: true, realizedPnl: true },
      orderBy: { closedAt: "asc" },
    }),
  ]);

  const report = buildDailyEngineReport({
    sessionDate: input.session.sessionDate,
    journals,
    trades: trades.map((trade) => ({ symbol: trade.symbol, realizedPnl: trade.realizedPnl })),
  });

  await journalDailyReportGenerated({
    userId: input.userId,
    accountId: input.accountId,
    sessionDate: input.session.sessionDate,
    report,
    occurredAt,
  });
  console.log("[DailyEngineReport] Generated", { userId: input.userId, accountId: input.accountId, ...report });
  return report;
}
