import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";

export type TodayTrade = {
  id: string;
  symbol: string;
  status: "OPEN" | "CLOSED" | "CANCELED" | "FAULTED";
  openedAt: string | null;
  closedAt: string | null;
  entryPrice: string | null;
  exitPrice: string | null;
  qty: string | null;
  /**
   * Realized P/L for the trade. Preferentially sourced from
   * `TradeEpisode.realizedPnl` — that column is written at close-time by
   * `storeRealizedPnlFromAttributions` from the trade lifecycle, so it stays
   * in sync with whatever commission profile was active when the trade closed
   * (e.g. $0 for Wealthsimple-style brokers, $2 round-trip for IBKR-style).
   *
   * Falls back to the on-the-fly VWAP math over `FillAttribution` rows when
   * the column hasn't been computed (the 0-default from the schema for
   * legacy trades predating the close-time compute).
   *
   * `null` means the trade is OPEN and has had no exit fills yet.
   */
  realizedPnl: string | null;
};

export type TodayTradesSummary = {
  total: number;
  holding: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: string;
};

export type TodayTradesResponse = {
  trades: TodayTrade[];
  summary: TodayTradesSummary;
};

const ENTRY_ROLE = "ENTRY";
const EXIT_ROLES = new Set(["PROTECTIVE_STOP", "TARGET", "TIME_EXIT", "EMERGENCY_EXIT"]);

function startOfToday(now: Date = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

function toDecimal(value: Decimal | null | undefined): Decimal {
  return new Decimal(value ?? 0);
}

/**
 * Compute the volume-weighted average fill price and total qty for a set of fills.
 * Returns `{ vwap: null, totalQty: 0 }` when no positive-qty fills are present.
 */
function vwapAndQty(fills: Array<{ qty: Decimal | null; price: Decimal | null }>): {
  vwap: string | null;
  totalQty: Decimal;
} {
  let totalQty = new Decimal(0);
  let notional = new Decimal(0);
  for (const fill of fills) {
    if (fill.qty == null || fill.price == null) continue;
    const qty = new Decimal(fill.qty);
    if (qty.lte(0)) continue;
    totalQty = totalQty.plus(qty);
    notional = notional.plus(qty.times(new Decimal(fill.price)));
  }
  if (totalQty.lte(0)) return { vwap: null, totalQty };
  return { vwap: notional.div(totalQty).toDecimalPlaces(4).toFixed(4), totalQty };
}

/**
 * Returns today's trade episodes for an account along with win-rate summary.
 * "Today" is the account/server-local calendar day; we include any episode
 * that opened OR closed within that window so the list reflects activity
 * the operator is actively monitoring on the trade console.
 */
export async function listTodayEngineTrades(input: { accountId: string; now?: Date }): Promise<TodayTradesResponse> {
  const dayStart = startOfToday(input.now);

  const rows = await prisma.tradeEpisode.findMany({
    where: {
      accountId: input.accountId,
      OR: [{ openedAt: { gte: dayStart } }, { closedAt: { gte: dayStart } }],
    },
    orderBy: [{ openedAt: "desc" }, { createdAt: "desc" }],
    include: {
      orderLegs: {
        include: {
          // Pull fills per leg so we can compute entry/exit VWAPs and realized P/L.
          fillAttributions: { include: { fill: true } },
        },
      },
    },
  });

  const trades: TodayTrade[] = rows.map((trade) => {
    const entryAttribs: Array<{ qty: Decimal | null; price: Decimal | null; commission: Decimal | null }> = [];
    const exitAttribs: Array<{ qty: Decimal | null; price: Decimal | null; commission: Decimal | null; attributedAt: Date }> = [];

    for (const leg of trade.orderLegs) {
      for (const attribution of leg.fillAttributions) {
        const item = {
          qty: attribution.qty,
          price: attribution.price,
          commission: attribution.commission,
          attributedAt: attribution.attributedAt,
        };
        if (leg.role === ENTRY_ROLE) entryAttribs.push(item);
        else if (EXIT_ROLES.has(leg.role)) exitAttribs.push(item);
      }
    }

    const { vwap: entryVwap, totalQty: entryQty } = vwapAndQty(entryAttribs);
    const { vwap: exitVwap, totalQty: exitQty } = vwapAndQty(exitAttribs);

    // Realized P/L computation policy:
    //   1. Prefer `tradeEpisode.realizedPnl` (close-time authoritative value,
    //      respects the active profile's commission config).
    //   2. Fall back to the on-the-fly VWAP math from `FillAttribution` rows
    //      when the column hasn't been populated (0-default for trades that
    //      closed before the lifecycle fix landed).
    //   3. If neither source has a value, return null (still pure-holding).
    const columnRealizedPnl = new Decimal(trade.realizedPnl ?? 0);
    const columnIsNonZero = !columnRealizedPnl.isZero();

    let onTheFlyRealizedPnl: string | null = null;
    if (entryVwap && exitVwap && entryQty.gt(0) && exitQty.gt(0)) {
      const matchedQty = Decimal.min(entryQty, exitQty);
      const gross = new Decimal(exitVwap).sub(new Decimal(entryVwap)).mul(matchedQty);
      const commissions = [...entryAttribs, ...exitAttribs].reduce(
        (sum, attribution) => sum.plus(toDecimal(attribution.commission)),
        new Decimal(0),
      );
      onTheFlyRealizedPnl = gross.sub(commissions).toDecimalPlaces(4).toFixed(4);
    }

    // For OPEN trades the lifecycle close-time compute hasn't run yet, so the
    // column stays at its 0 default. Always use the on-the-fly value while a
    // trade is still open so partial-exit P&L surfaces immediately.
    // For CLOSED trades prefer the column (which reflects the active commission
    // profile) and fall back to on-the-fly for legacy trades predating the
    // close-time compute.
    const realizedPnl: string | null =
      trade.status === "OPEN"
        ? onTheFlyRealizedPnl
        : columnIsNonZero
          ? columnRealizedPnl.toFixed(4)
          : onTheFlyRealizedPnl;

    // Hide exit price while the trade is still pure-holding; surface it as soon
    // as any exit attribution exists, even on OPEN episodes with a partial exit.
    const exitPrice = exitVwap ? exitVwap : trade.status === "OPEN" ? null : null;

    return {
      id: trade.id,
      symbol: trade.symbol,
      status: trade.status,
      openedAt: trade.openedAt?.toISOString() ?? null,
      closedAt: trade.closedAt?.toISOString() ?? null,
      entryPrice: entryVwap,
      exitPrice,
      qty: entryQty.gt(0) ? entryQty.toDecimalPlaces(4).toFixed(4) : null,
      realizedPnl,
    };
  });

  const summary = trades.reduce<TodayTradesSummary>(
    (acc, trade) => {
      acc.total += 1;
      if (trade.status === "OPEN") {
        acc.holding += 1;
      } else if (trade.status === "CLOSED" && trade.realizedPnl != null) {
        const pnl = new Decimal(trade.realizedPnl);
        if (pnl.gt(0)) acc.wins += 1;
        else if (pnl.lte(0)) acc.losses += 1;
        acc.totalPnl = new Decimal(acc.totalPnl).plus(pnl).toDecimalPlaces(4).toFixed(4);
      }
      return acc;
    },
    { total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0.0000" },
  );

  const closedCount = summary.wins + summary.losses;
  summary.winRate = closedCount > 0 ? Number(((summary.wins / closedCount) * 100).toFixed(2)) : 0;

  return { trades, summary };
}