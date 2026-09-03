"use client";

import { Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { SymbolSearch } from "@/components/market/SymbolSearch";

interface AnalysisSymbolPickerProps {
  selectedSymbol: string | null;
  onSelect: (symbol: string) => void;
  onClear: () => void;
}

export function AnalysisSymbolPicker({
  selectedSymbol,
  onSelect,
  onClear,
}: AnalysisSymbolPickerProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Search className="size-4" />
          Symbol
        </CardTitle>
        <CardDescription>
          Search for a stock to load chart data, news, and planning inputs.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="analysis-symbol-search">Stock symbol</Label>
          <SymbolSearch
            id="analysis-symbol-search"
            placeholder={selectedSymbol ? "Change symbol..." : "Search symbol..."}
            onSelect={(symbol) => onSelect(symbol.toUpperCase())}
          />
        </div>

        {selectedSymbol ? (
          <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Selected</p>
              <Badge variant="secondary" className="mt-1 font-mono">
                {selectedSymbol}
              </Badge>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={onClear}>
              Clear
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
