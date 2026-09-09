"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type MostActiveSymbol } from "@/lib/market-data/types";

interface MostActiveScreenerTableProps {
  items: MostActiveSymbol[];
  selectedSymbol: string | null;
  analyzingSymbol: string | null;
  analyzedSymbols: Set<string>;
  onAnalyze: (symbol: string) => void;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 0,
  }).format(value);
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

export function MostActiveScreenerTable({
  items,
  selectedSymbol,
  analyzingSymbol,
  analyzedSymbols,
  onAnalyze,
}: MostActiveScreenerTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead>Company</TableHead>
          <TableHead>Exchange</TableHead>
          <TableHead className="text-right">Volume</TableHead>
          <TableHead className="text-right">Price</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Action</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => {
          const isAnalyzing = analyzingSymbol === item.symbol;
          const isSelected = selectedSymbol === item.symbol;
          const hasAnalysis = analyzedSymbols.has(item.symbol);

          return (
            <TableRow key={item.symbol} data-state={isSelected ? "selected" : undefined}>
              <TableCell>
                <Link
                  href={`/markets/${encodeURIComponent(item.symbol)}`}
                  className="font-mono font-semibold text-primary underline-offset-4 hover:underline"
                >
                  {item.symbol}
                </Link>
              </TableCell>
              <TableCell className="min-w-48 whitespace-normal">
                <div className="font-medium">{item.shortName || item.symbol}</div>
                <div className="text-xs text-muted-foreground">{item.quoteType || "EQUITY"}</div>
              </TableCell>
              <TableCell>
                <Badge variant="outline">{item.exchange || "—"}</Badge>
              </TableCell>
              <TableCell className="text-right font-mono">
                {formatNumber(item.volume)}
              </TableCell>
              <TableCell className="text-right font-mono">
                {formatPrice(item.regularMarketPrice, item.currency)}
              </TableCell>
              <TableCell>
                {isAnalyzing ? (
                  <Badge variant="secondary">Analyzing</Badge>
                ) : hasAnalysis ? (
                  <Badge variant="success">Analyzed</Badge>
                ) : (
                  <Badge variant="outline">Ready</Badge>
                )}
              </TableCell>
              <TableCell className="text-right">
                <Button
                  type="button"
                  size="sm"
                  variant={hasAnalysis ? "outline" : "default"}
                  disabled={isAnalyzing}
                  aria-label={`${hasAnalysis ? "Rerun analysis for" : "Analyze"} ${item.symbol}`}
                  onClick={() => onAnalyze(item.symbol)}
                >
                  {isAnalyzing ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                  {hasAnalysis ? "Rerun" : "Analyze"}
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
