"use client";

import * as React from "react";
import { Calculator } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  calculateAtrRiskReward,
  calculateRiskReward,
  roundTo,
  toRiskRewardDisplayValues,
  type RiskRewardCalculation,
} from "@/lib/analysis/risk-reward";
import { type EntryPlannerDirection } from "@/lib/analysis/types";

interface EntryPlannerProps {
  quotePrice?: number | null;
  atr14?: number | null;
  canAnalyze?: boolean;
  isAnalyzing?: boolean;
  showHeader?: boolean;
  showAnalyzeButton?: boolean;
  className?: string;
  contentClassName?: string;
  onChange?: (calculation: RiskRewardCalculation | null) => void;
  onAnalyze?: (calculation: RiskRewardCalculation) => void;
}

function parsePositiveNumber(value: string): number | null {
  if (!value.trim()) return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function FieldError({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-destructive">{children}</p>;
}

function ResultRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono font-medium">{value}</span>
    </div>
  );
}

export function EntryPlanner({
  quotePrice,
  atr14,
  canAnalyze = true,
  isAnalyzing = false,
  showHeader = true,
  showAnalyzeButton = true,
  className,
  contentClassName,
  onChange,
  onAnalyze,
}: EntryPlannerProps) {
  const [direction, setDirection] = React.useState<EntryPlannerDirection>("long");
  const [entryPrice, setEntryPrice] = React.useState("");
  const [targetProfitPercent, setTargetProfitPercent] = React.useState("10");
  const [maxLossPercent, setMaxLossPercent] = React.useState("5");
  const [entryEdited, setEntryEdited] = React.useState(false);
  const [riskEdited, setRiskEdited] = React.useState(false);

  React.useEffect(() => {
    if (entryEdited || !quotePrice || !Number.isFinite(quotePrice)) return;
    setEntryPrice(quotePrice.toFixed(2));
  }, [entryEdited, quotePrice]);

  React.useEffect(() => {
    if (riskEdited || !quotePrice || !Number.isFinite(quotePrice)) return;

    const atrCalculation = calculateAtrRiskReward({
      direction,
      entryPrice: quotePrice,
      atr14: atr14 ?? null,
    });
    if (!atrCalculation) return;

    setMaxLossPercent(String(roundTo(atrCalculation.maxLossPercent, 2)));
    setTargetProfitPercent(String(roundTo(atrCalculation.targetProfitPercent, 2)));
  }, [atr14, direction, quotePrice, riskEdited]);

  const parsedEntryPrice = parsePositiveNumber(entryPrice);
  const parsedTargetProfitPercent = parsePositiveNumber(targetProfitPercent);
  const parsedMaxLossPercent = parsePositiveNumber(maxLossPercent);

  const calculation = React.useMemo(
    () =>
      parsedEntryPrice && parsedTargetProfitPercent && parsedMaxLossPercent
        ? calculateRiskReward({
            direction,
            entryPrice: parsedEntryPrice,
            targetProfitPercent: parsedTargetProfitPercent,
            maxLossPercent: parsedMaxLossPercent,
          })
        : null,
    [direction, parsedEntryPrice, parsedTargetProfitPercent, parsedMaxLossPercent],
  );

  React.useEffect(() => {
    onChange?.(calculation);
  }, [calculation, onChange]);

  const display = calculation ? toRiskRewardDisplayValues(calculation) : null;

  function handleEntryPriceChange(value: string) {
    setEntryEdited(true);
    setEntryPrice(value);
  }

  function handleAnalyzeClick() {
    if (!calculation) return;
    onAnalyze?.(calculation);
  }

  return (
    <Card className={className}>
      {showHeader ? (
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Calculator className="size-4" />
            Entry planner
          </CardTitle>
          <CardDescription>
            Estimate stop, target, and risk/reward before requesting AI analysis.
          </CardDescription>
        </CardHeader>
      ) : null}
      <CardContent className={cn("space-y-4", contentClassName)}>
        <div className="space-y-2">
          <Label htmlFor="analysis-direction">Direction</Label>
          <Select
            id="analysis-direction"
            value={direction}
            onChange={(event) => setDirection(event.target.value as EntryPlannerDirection)}
          >
            <SelectItem value="long">Long</SelectItem>
            <SelectItem value="short">Short</SelectItem>
          </Select>
        </div>

        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
          <div className="space-y-2">
            <Label htmlFor="analysis-entry-price">Entry price</Label>
            <Input
              id="analysis-entry-price"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={entryPrice}
              onChange={(event) => handleEntryPriceChange(event.target.value)}
              placeholder={quotePrice ? quotePrice.toFixed(2) : "0.00"}
              aria-invalid={entryPrice.trim() !== "" && !parsedEntryPrice}
            />
            {entryPrice.trim() !== "" && !parsedEntryPrice ? (
              <FieldError>Enter a positive entry price.</FieldError>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="analysis-profit-percent">Target profit %</Label>
            <Input
              id="analysis-profit-percent"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.1"
              value={targetProfitPercent}
              onChange={(event) => {
                setRiskEdited(true);
                setTargetProfitPercent(event.target.value);
              }}
              aria-invalid={targetProfitPercent.trim() !== "" && !parsedTargetProfitPercent}
            />
            {targetProfitPercent.trim() !== "" && !parsedTargetProfitPercent ? (
              <FieldError>Enter a positive target percent.</FieldError>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="analysis-loss-percent">Max loss %</Label>
            <Input
              id="analysis-loss-percent"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.1"
              value={maxLossPercent}
              onChange={(event) => {
                setRiskEdited(true);
                setMaxLossPercent(event.target.value);
              }}
              aria-invalid={maxLossPercent.trim() !== "" && !parsedMaxLossPercent}
            />
            {maxLossPercent.trim() !== "" && !parsedMaxLossPercent ? (
              <FieldError>Enter a positive max loss percent.</FieldError>
            ) : null}
          </div>
        </div>

        <div className="rounded-md border bg-muted/30 p-3">
          {display ? (
            <div className="space-y-2">
              <ResultRow label="Stop loss" value={`$${display.stopLossPrice.toFixed(2)}`} />
              <ResultRow label="Target" value={`$${display.targetPrice.toFixed(2)}`} />
              <ResultRow label="Risk / share" value={`$${display.riskPerShare.toFixed(2)}`} />
              <ResultRow label="Reward / share" value={`$${display.rewardPerShare.toFixed(2)}`} />
              <ResultRow label="Risk/reward" value={`${display.riskRewardRatio.toFixed(2)}R`} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground" role="status">
              Enter valid positive values to calculate stop, target, and risk/reward.
            </p>
          )}
        </div>

        {showAnalyzeButton ? (
          <Button
            type="button"
            className="w-full"
            disabled={!calculation || !canAnalyze || isAnalyzing}
            onClick={handleAnalyzeClick}
          >
            {isAnalyzing ? "Analyzing..." : "Analyze"}
          </Button>
        ) : null}
        {!canAnalyze ? (
          <p className="text-xs text-muted-foreground" role="status">
            Select a symbol before running AI analysis.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
