"use client";

import * as React from "react";
import useSWR from "swr";
import { cn } from "@/lib/utils";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

interface Transaction {
  id: string;
  type: string;
  symbol: string | null;
  qty: number | null;
  price: number | null;
  amount: number;
  balance: number;
  description: string | null;
  occurredAt: string;
}

interface TransactionsResponse {
  transactions: Transaction[];
  nextCursor?: string;
}

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const TYPE_LABELS: Record<string, string> = {
  DEPOSIT: "Deposit",
  WITHDRAWAL: "Withdrawal",
  BUY: "Buy",
  SELL: "Sell",
  DIVIDEND: "Dividend",
  INTEREST: "Interest",
  FEE: "Fee",
  ADJUSTMENT: "Adjustment",
  SPLIT: "Split",
};

const TYPE_COLORS: Record<string, string> = {
  BUY: "bg-red-500/15 text-red-700 dark:bg-red-500/20 dark:text-red-400",
  SELL: "bg-green-500/15 text-green-700 dark:bg-green-500/20 dark:text-green-400",
  DEPOSIT:
    "bg-blue-500/15 text-blue-700 dark:bg-blue-500/20 dark:text-blue-400",
  WITHDRAWAL:
    "bg-orange-500/15 text-orange-700 dark:bg-orange-500/20 dark:text-orange-400",
};

function fmtCurrency(val: number | null | undefined): string {
  if (val == null) return "—";
  return Number(val).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

function fmtQty(val: number | null | undefined): string {
  if (val == null) return "—";
  return Number(val).toLocaleString(undefined, { maximumFractionDigits: 8 });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

type FilterType = "ALL" | "BUY" | "SELL" | "DEPOSIT" | "WITHDRAWAL";

export default function TransactionsPage() {
  const [filter, setFilter] = React.useState<FilterType>("ALL");
  const [cursor, setCursor] = React.useState<string | null>(null);

  const { data, isLoading } = useSWR<TransactionsResponse>(
    `/api/v1/transactions?limit=50${cursor ? `&cursor=${cursor}` : ""}`,
    fetcher,
    { refreshInterval: 15000 },
  );

  const allTransactions = data?.transactions ?? [];
  const transactions =
    filter === "ALL"
      ? allTransactions
      : allTransactions.filter((t) => t.type === filter);

  function handleFilterChange(e: React.ChangeEvent<HTMLSelectElement>) {
    setFilter(e.target.value as FilterType);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Transaction History
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          Your cash account ledger
        </p>
      </div>

      {/* Filter bar */}
      <div className="flex items-center gap-3">
        <label htmlFor="type-filter" className="text-sm text-muted-foreground">
          Filter by type
        </label>
        <select
          id="type-filter"
          value={filter}
          onChange={handleFilterChange}
          className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm hover:bg-accent hover:text-accent-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="ALL">All</option>
          <option value="BUY">Buy</option>
          <option value="SELL">Sell</option>
          <option value="DEPOSIT">Deposit</option>
          <option value="WITHDRAWAL">Withdrawal</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date / Time</TableHead>
              <TableHead>Type</TableHead>
              <TableHead className="text-right">Symbol</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead>Description</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell>
                    <Skeleton className="h-4 w-28" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-5 w-16 rounded-full" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-12" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-16" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-16" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-20" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-20" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-32" />
                  </TableCell>
                </TableRow>
              ))
            ) : transactions.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={8}
                  className="h-24 text-center text-muted-foreground text-sm"
                >
                  No transactions yet
                </TableCell>
              </TableRow>
            ) : (
              transactions.map((tx) => {
                const isPositive = tx.amount >= 0;
                const badgeClass =
                  TYPE_COLORS[tx.type] ?? "bg-muted text-muted-foreground";

                return (
                  <TableRow key={tx.id}>
                    {/* Date / Time */}
                    <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                      {formatDateTime(tx.occurredAt)}
                    </TableCell>

                    {/* Type badge */}
                    <TableCell>
                      <Badge className={cn("text-xs", badgeClass)}>
                        {TYPE_LABELS[tx.type] ?? tx.type}
                      </Badge>
                    </TableCell>

                    {/* Symbol */}
                    <TableCell className="text-right font-mono text-sm">
                      {tx.symbol ?? "—"}
                    </TableCell>

                    {/* Qty */}
                    <TableCell className="text-right tabular-nums text-sm">
                      {fmtQty(tx.qty)}
                    </TableCell>

                    {/* Price */}
                    <TableCell className="text-right tabular-nums text-sm">
                      {fmtCurrency(tx.price)}
                    </TableCell>

                    {/* Amount */}
                    <TableCell
                      className={cn(
                        "text-right tabular-nums text-sm font-medium",
                        isPositive
                          ? "text-green-600 dark:text-green-400"
                          : "text-red-600 dark:text-red-400",
                      )}
                    >
                      {isPositive ? "+" : ""}
                      {fmtCurrency(tx.amount)}
                    </TableCell>

                    {/* Balance */}
                    <TableCell className="text-right tabular-nums text-sm text-muted-foreground">
                      {fmtCurrency(tx.balance)}
                    </TableCell>

                    {/* Description */}
                    <TableCell className="text-sm text-muted-foreground max-w-[200px] truncate">
                      {tx.description ?? "—"}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* Load more */}
      {data?.nextCursor && (
        <div className="flex justify-center">
          <button
            onClick={() => setCursor(data.nextCursor!)}
            className="h-9 px-4 rounded-md border border-input bg-background text-sm hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            Load more
          </button>
        </div>
      )}
    </div>
  );
}
