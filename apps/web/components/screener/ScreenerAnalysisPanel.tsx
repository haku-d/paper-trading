"use client";

import Link from "next/link";
import { AlertCircle, Loader2, Sparkles } from "lucide-react";
import { AnalysisResultCard } from "@/components/analysis/AnalysisResultCard";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { type AnalyzeStockSuccess } from "@/lib/analysis/types";

interface ScreenerAnalysisPanelProps {
  symbol: string | null;
  result: AnalyzeStockSuccess | null;
  error: string | null;
  isLoading: boolean;
}

export function ScreenerAnalysisPanel({
  symbol,
  result,
  error,
  isLoading,
}: ScreenerAnalysisPanelProps) {
  if (!symbol) {
    return (
      <Card className="h-full">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="size-5" />
            Trading advice
          </CardTitle>
          <CardDescription>
            Run analysis on a most-active stock to see recommendation, confidence, entry considerations, and risk notes.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Select `Analyze` on any row to load advice here. The screener does not place trades.
        </CardContent>
      </Card>
    );
  }

  if (isLoading) {
    return (
      <Card className="h-full" aria-busy="true">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
            Analyzing {symbol}
          </CardTitle>
          <CardDescription>
            Preparing market data and rules-based trading advice.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          This may take a few seconds depending on market-data availability.
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="h-full border-destructive/40" role="alert">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertCircle className="size-5 text-destructive" />
            Analysis unavailable for {symbol}
          </CardTitle>
          <CardDescription>{error}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={`/analysis?symbol=${encodeURIComponent(symbol)}`}>Open analysis page</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!result) return null;

  return (
    <div className="space-y-3">
      <AnalysisResultCard analysis={result.analysis} />
      <Card>
        <CardContent className="pt-6 text-xs text-muted-foreground">
          Data context: {result.dataContext.decisionData.barsUsed} decision bars used
          {result.dataContext.decisionData.latestBarAt
            ? `, latest bar ${new Date(result.dataContext.decisionData.latestBarAt).toLocaleString()}`
            : ""}
          . This is decision support only and does not place orders.
        </CardContent>
      </Card>
    </div>
  );
}
