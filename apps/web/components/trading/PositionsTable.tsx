"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Trash2 } from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Position {
  id: string;
  symbol: string;
  assetType: string;
  quantity: number;
  averageCost: number;
  totalCost: number;
  currentPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  realizedPnl: number;
}

export interface PositionsTableProps {
  onPositionClosed?: () => void;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function fmtCurrency(val: number | null | undefined): string {
  if (val == null) return "—";
  return Number(val).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

function fmtPct(val: number | null | undefined): string {
  if (val == null) return "—";
  const n = Number(val);
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

function fmtQty(val: number | null | undefined): string {
  if (val == null) return "—";
  return Number(val).toLocaleString(undefined, { maximumFractionDigits: 8 });
}

// ─── PositionsTable ───────────────────────────────────────────────────────────

export function PositionsTable({ onPositionClosed }: PositionsTableProps) {
  const { data, isLoading, mutate } = useSWR<{ positions: Position[] }>(
    "/api/v1/positions",
    fetcher,
    { refreshInterval: 5000 }
  );

  const [closingSymbol, setClosingSymbol] = React.useState<string | null>(null);

  const positions = data?.positions ?? [];

  // ─── Close position ──────────────────────────────────────────────────────

  async function handleClose(symbol: string, qty: number) {
    const confirmed = window.confirm(
      `Close entire position of ${fmtQty(qty)} shares in ${symbol} at market price?`
    );
    if (!confirmed) return;

    setClosingSymbol(symbol);
    try {
      const res = await fetch(`/api/v1/positions/${symbol}`, {
        method: "DELETE",
      });
      const json = await res.json();

      if (res.ok) {
        const fill = json?.fillPrice != null ? fmtCurrency(Number(json.fillPrice)) : "";
        toast.success(
          fill
            ? `${symbol} position closed at ${fill}`
            : `${symbol} position closed`
        );
        mutate(); // refresh positions
        onPositionClosed?.(); // let parent refresh orders too
      } else {
        toast.error(json?.error ?? "Failed to close position");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setClosingSymbol(null);
    }
  }

  // ─── Loading state ───────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  // ─── Empty state ─────────────────────────────────────────────────────────

  if (!positions.length) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        No open positions.{" "}
        <span className="text-foreground/70">Place an order to get started.</span>
      </p>
    );
  }

  // ─── Table ───────────────────────────────────────────────────────────────

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead className="text-right">Qty</TableHead>
          <TableHead className="text-right">Avg Cost</TableHead>
          <TableHead className="text-right">Current Price</TableHead>
          <TableHead className="text-right">Market Value</TableHead>
          <TableHead className="text-right">Unrealized P&amp;L</TableHead>
          <TableHead className="text-right">P&amp;L %</TableHead>
          <TableHead className="text-right">Realized P&amp;L</TableHead>
          <TableHead className="w-12" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {positions.map((pos) => {
          const pnlUp = pos.unrealizedPnl >= 0;
          const pnlClass = pnlUp
            ? "text-green-600 dark:text-green-400"
            : "text-red-600 dark:text-red-400";

          return (
            <TableRow key={pos.id}>
              {/* Symbol */}
              <TableCell className="font-mono font-semibold">
                {pos.symbol}
              </TableCell>

              {/* Qty */}
              <TableCell className="text-right tabular-nums text-sm">
                {fmtQty(pos.quantity)}
              </TableCell>

              {/* Avg Cost */}
              <TableCell className="text-right tabular-nums text-sm">
                {fmtCurrency(pos.averageCost)}
              </TableCell>

              {/* Current Price */}
              <TableCell className="text-right tabular-nums text-sm">
                {fmtCurrency(pos.currentPrice)}
              </TableCell>

              {/* Market Value */}
              <TableCell className="text-right tabular-nums text-sm">
                {fmtCurrency(pos.marketValue)}
              </TableCell>

              {/* Unrealized P&L */}
              <TableCell
                className={cn("text-right tabular-nums text-sm font-medium", pnlClass)}
              >
                {fmtCurrency(pos.unrealizedPnl)}
              </TableCell>

              {/* Unrealized P&L % */}
              <TableCell
                className={cn("text-right tabular-nums text-sm font-medium", pnlClass)}
              >
                {fmtPct(pos.unrealizedPnlPct)}
              </TableCell>

              {/* Realized P&L */}
              <TableCell className="text-right tabular-nums text-sm text-muted-foreground">
                {fmtCurrency(pos.realizedPnl)}
              </TableCell>

              {/* Close button */}
              <TableCell>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                  onClick={() => handleClose(pos.symbol, pos.quantity)}
                  disabled={closingSymbol === pos.symbol}
                  title={`Close ${pos.symbol} position`}
                >
                  <Trash2 className="size-3.5" />
                  <span className="sr-only">Close position</span>
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
