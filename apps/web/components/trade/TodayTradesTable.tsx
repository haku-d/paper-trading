"use client";

import * as React from "react";
import { ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { Quote } from "@/lib/market-data/types";

export type TodayTradeStatus = "OPEN" | "CLOSED" | "CANCELED" | "FAULTED";

export type TodayTrade = {
  id: string;
  symbol: string;
  status: TodayTradeStatus;
  openedAt: string | null;
  closedAt: string | null;
  entryPrice: string | null;
  exitPrice: string | null;
  qty: string | null;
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

export function fmtPrice(value: string | null | undefined): string {
  if (value == null) return "—";
  const n = Number(value);
  if (Number.isNaN(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

export function fmtPnl(value: string | null | undefined): string {
  if (value == null) return "—";
  const n = Number(value);
  if (Number.isNaN(n)) return "—";
  const formatted = n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
  return n > 0 ? `+${formatted}` : formatted;
}

export function pnlClassName(value: string | null | undefined): string | undefined {
  if (value == null) return undefined;
  const n = Number(value);
  if (Number.isNaN(n) || n === 0) return undefined;
  return n > 0 ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400";
}

export function fmtDateTime(value: string, timeZone?: string | null): string {
  const date = new Date(value);
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    month: "short",
    day: "numeric",
  };
  if (timeZone) options.timeZone = timeZone;
  return date.toLocaleString("en-US", options);
}

export function fmtQty(value: string | null | undefined): string {
  if (value == null) return "—";
  const n = Number(value);
  if (Number.isNaN(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

export function tradeStatusBadge(trade: TodayTrade) {
  if (trade.status === "OPEN") return <Badge variant="secondary">Holding</Badge>;
  if (trade.status === "CLOSED") {
    if (trade.realizedPnl == null) return <Badge variant="outline">Closed</Badge>;
    const pnl = Number(trade.realizedPnl);
    if (!Number.isNaN(pnl) && pnl > 0) return <Badge variant="success">Win</Badge>;
    return <Badge variant="destructive">Lose</Badge>;
  }
  if (trade.status === "CANCELED") return <Badge variant="outline">Canceled</Badge>;
  return <Badge variant="destructive">Faulted</Badge>;
}

function CurrentPriceCell({ quote }: { quote: Quote | undefined }) {
  const prevPriceRef = React.useRef<number | null>(null);
  const [flashClass, setFlashClass] = React.useState<string>("");

  React.useEffect(() => {
    if (!quote) return;
    const prevPrice = prevPriceRef.current;
    if (prevPrice !== null && prevPrice !== quote.price) {
      const isUp = quote.price > prevPrice;
      setFlashClass(isUp ? "flash-up" : "flash-down");
      const timer = setTimeout(() => setFlashClass(""), 600);
      prevPriceRef.current = quote.price;
      return () => clearTimeout(timer);
    }
    prevPriceRef.current = quote.price;
  }, [quote?.price]);

  if (!quote) {
    return <span className="text-muted-foreground">—</span>;
  }

  return (
    <span className={cn("inline-block rounded-sm px-1 tabular-nums", flashClass)}>
      {fmtPrice(String(quote.price))}
    </span>
  );
}

export function TodayTradesTable({
  trades,
  loading,
  userTimeZone,
  currentQuotes,
}: {
  trades: TodayTrade[];
  loading: boolean;
  userTimeZone: string | null;
  /**
   * Optional map of `symbol -> latest Quote` for every trade in the table,
   * regardless of status. The map drives the "Current price" column so the
   * operator can see live marks next to each row — holding positions update
   * in real time, and just-closed trades keep ticking until they age off the
   * list. Quotes are expected to come from `useMarketStream` (real-time
   * SSE/WebSocket feed).
   */
  currentQuotes?: Record<string, Quote>;
}) {
  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-10 w-full" />)}
      </div>
    );
  }

  if (trades.length === 0) {
    return (
      <div className="flex min-h-32 flex-col items-center justify-center rounded-lg border border-dashed p-6 text-center">
        <ListChecks className="size-6 text-muted-foreground" />
        <p className="mt-2 text-sm font-semibold">No trades yet today</p>
        <p className="mt-1 max-w-sm text-xs text-muted-foreground">
          Once the autonomous engine opens or closes an episode, it will show up here with entry/exit prices and P/L.
        </p>
      </div>
    );
  }

  return (
    <>
      <style>{`
        @keyframes today-trades-flash-up {
          0% { background-color: transparent; }
          25% { background-color: rgba(34, 197, 94, 0.25); }
          100% { background-color: transparent; }
        }
        @keyframes today-trades-flash-down {
          0% { background-color: transparent; }
          25% { background-color: rgba(239, 68, 68, 0.25); }
          100% { background-color: transparent; }
        }
        .flash-up { animation: today-trades-flash-up 0.6s ease-out; }
        .flash-down { animation: today-trades-flash-down 0.6s ease-out; }
      `}</style>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Symbol</TableHead>
            <TableHead>Entry time</TableHead>
            <TableHead>Exit time</TableHead>
            <TableHead className="text-right">Qty</TableHead>
            <TableHead className="text-right">Entry price</TableHead>
            <TableHead className="text-right">Current price</TableHead>
            <TableHead className="text-right">Exit price</TableHead>
            <TableHead className="text-right">P/L</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {trades.map((trade) => {
            const quote = currentQuotes?.[trade.symbol];
            return (
              <TableRow key={trade.id}>
                <TableCell className="font-mono font-semibold">{trade.symbol}</TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                  {trade.openedAt ? fmtDateTime(trade.openedAt, userTimeZone) : "—"}
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                  {trade.closedAt ? fmtDateTime(trade.closedAt, userTimeZone) : "—"}
                </TableCell>
                <TableCell className="text-right text-xs tabular-nums">{fmtQty(trade.qty)}</TableCell>
                <TableCell className="text-right text-xs tabular-nums">{fmtPrice(trade.entryPrice)}</TableCell>
                <TableCell className="text-right text-xs tabular-nums">
                  <CurrentPriceCell quote={quote} />
                </TableCell>
                <TableCell className="text-right text-xs tabular-nums">{trade.status === "OPEN" ? "—" : fmtPrice(trade.exitPrice)}</TableCell>
                <TableCell className={cn("text-right text-xs tabular-nums font-semibold", pnlClassName(trade.realizedPnl))}>
                  {fmtPnl(trade.realizedPnl)}
                </TableCell>
                <TableCell>{tradeStatusBadge(trade)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}