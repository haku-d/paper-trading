"use client";

import * as React from "react";
import { ArrowUpDown } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type DayTradingScannerItem } from "@/lib/trading-engine/market-active-symbols";

interface DayTradingScreenerTableProps {
  items: DayTradingScannerItem[];
}

type SortKey = "rank" | "price" | "gapPercent" | "relativeVolume" | "averageDailyVolume" | "atrPercent" | "activityScore";
type SortDirection = "asc" | "desc";

type SortState = {
  key: SortKey;
  direction: SortDirection;
} | null;

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

function formatMultiple(value: number): string {
  return `${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)}x`;
}

function formatPrice(value: number, currency: string): string {
  if (!Number.isFinite(value) || value <= 0) return "—";

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency || "CAD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatSignedPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";

  return new Intl.NumberFormat("en-US", {
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value) + "%";
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "—";

  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value) + "%";
}

function getChangeClassName(value: number | null): string {
  if (value === null) return "text-muted-foreground";
  if (value > 0) return "text-green-600 dark:text-green-400";
  if (value < 0) return "text-red-600 dark:text-red-400";
  return "text-muted-foreground";
}

function getSortValue(item: DayTradingScannerItem, sortKey: SortKey): number {
  switch (sortKey) {
    case "rank":
      return item.rank;
    case "price":
      return item.price;
    case "gapPercent":
      return item.gapPercent ?? Number.NEGATIVE_INFINITY;
    case "relativeVolume":
      return item.relativeVolume;
    case "averageDailyVolume":
      return item.averageDailyVolume;
    case "atrPercent":
      return item.atrPercent;
    case "activityScore":
      return item.activityScore;
  }
}

function SortableHeader({
  label,
  sortKey,
  sort,
  onSort,
  className = "",
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const isActive = sort?.key === sortKey;
  const directionLabel = isActive ? (sort.direction === "asc" ? "ascending" : "descending") : "not sorted";

  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1 hover:text-foreground ${className}`}
      aria-label={`Sort by ${label}; currently ${directionLabel}`}
      onClick={() => onSort(sortKey)}
    >
      <span>{label}</span>
      <ArrowUpDown className="size-3.5" aria-hidden="true" />
      {isActive ? <span className="sr-only">({directionLabel})</span> : null}
    </button>
  );
}

export function DayTradingScreenerTable({ items }: DayTradingScreenerTableProps) {
  const [sort, setSort] = React.useState<SortState>({ key: "activityScore", direction: "desc" });

  function handleSort(key: SortKey) {
    setSort((current) => {
      if (current?.key === key) {
        return { key, direction: current.direction === "asc" ? "desc" : "asc" };
      }

      return { key, direction: key === "rank" ? "asc" : "desc" };
    });
  }

  const sortedItems = React.useMemo(() => {
    if (!sort) return items;

    return [...items].sort((a, b) => {
      const comparison = getSortValue(a, sort.key) - getSortValue(b, sort.key);
      return sort.direction === "asc" ? comparison : -comparison;
    });
  }, [items, sort]);

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>
            <SortableHeader label="Rank" sortKey="rank" sort={sort} onSort={handleSort} />
          </TableHead>
          <TableHead>Symbol</TableHead>
          <TableHead>Name</TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Score" sortKey="activityScore" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Price" sortKey="price" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Gap" sortKey="gapPercent" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="RVOL" sortKey="relativeVolume" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">Volume</TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Avg Vol" sortKey="averageDailyVolume" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="ATR %" sortKey="atrPercent" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sortedItems.map((item) => (
          <TableRow key={item.symbol}>
            <TableCell className="font-mono text-muted-foreground">#{item.rank}</TableCell>
            <TableCell className="font-mono font-semibold">{item.symbol}</TableCell>
            <TableCell className="min-w-48 whitespace-normal">
              <div className="font-medium">{item.shortName || item.symbol}</div>
              <div className="text-xs text-muted-foreground">{item.exchange || "TSX"}</div>
            </TableCell>
            <TableCell className="text-right font-mono">{item.activityScore}</TableCell>
            <TableCell className="text-right font-mono">{formatPrice(item.price, item.currency)}</TableCell>
            <TableCell className={`text-right font-mono ${getChangeClassName(item.gapPercent)}`}>
              <div>{formatSignedPercent(item.gapPercent)}</div>
              <div className="text-xs text-muted-foreground">{item.gapSource === "pre_market" ? "pre" : "open"}</div>
            </TableCell>
            <TableCell className="text-right font-mono">{formatMultiple(item.relativeVolume)}</TableCell>
            <TableCell className="text-right font-mono">{formatNumber(item.volume)}</TableCell>
            <TableCell className="text-right font-mono">{formatNumber(item.averageDailyVolume)}</TableCell>
            <TableCell className="text-right font-mono">
              <div>{formatPercent(item.atrPercent)}</div>
              <div className="text-xs text-muted-foreground">{formatPrice(item.atr14, item.currency)}</div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
