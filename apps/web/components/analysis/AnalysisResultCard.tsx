"use client";

import { AlertTriangle, CheckCircle2, ListChecks, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { type AnalyzeStockResponse } from "@/lib/analysis/types";

interface AnalysisResultCardProps {
  analysis: AnalyzeStockResponse;
}

function titleCase(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function formatPrice(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function Section({
  title,
  items,
}: {
  title: string;
  items: string[];
}) {
  if (items.length === 0) return null;

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="space-y-1.5 text-sm text-muted-foreground">
        {items.map((item, index) => (
          <li key={`${title}-${index}`} className="flex gap-2">
            <span aria-hidden="true" className="mt-2 size-1 rounded-full bg-muted-foreground/60" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AnalysisResultCard({ analysis }: AnalysisResultCardProps) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="size-5" />
              AI Analysis for {analysis.symbol}
            </CardTitle>
            <CardDescription>
              Generated {new Date(analysis.generatedAt).toLocaleString()}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{titleCase(analysis.recommendation)}</Badge>
            <Badge variant="secondary">{titleCase(analysis.confidence)} confidence</Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm leading-6">{analysis.summary}</p>

        <div className="grid gap-4 rounded-md border bg-muted/30 p-4 sm:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold">Support</h3>
            <p className="mt-1 font-mono text-sm text-muted-foreground">
              {analysis.keyLevels.support.length > 0
                ? analysis.keyLevels.support.map(formatPrice).join(" • ")
                : "—"}
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Resistance</h3>
            <p className="mt-1 font-mono text-sm text-muted-foreground">
              {analysis.keyLevels.resistance.length > 0
                ? analysis.keyLevels.resistance.map(formatPrice).join(" • ")
                : "—"}
            </p>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Section title="Technical setup" items={analysis.technicalSetup} />
          <Section title="News summary" items={analysis.newsSummary} />
          <Section title="Entry considerations" items={analysis.entryConsiderations} />
          <Section title="Risk management" items={analysis.riskManagement} />
        </div>

        {analysis.warnings.length > 0 ? (
          <section className="rounded-md border border-yellow-500/30 bg-yellow-500/5 p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <AlertTriangle className="size-4 text-yellow-700 dark:text-yellow-400" />
              Warnings
            </h3>
            <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
              {analysis.warnings.map((warning, index) => (
                <li key={index} className="flex gap-2">
                  <ListChecks className="mt-0.5 size-4 shrink-0" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="flex gap-2 rounded-md border p-3 text-xs text-muted-foreground">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <p>{analysis.disclaimer}</p>
        </div>
      </CardContent>
    </Card>
  );
}
