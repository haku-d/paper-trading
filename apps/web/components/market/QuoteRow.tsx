"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X, TrendingUp, TrendingDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { type Quote } from "@/lib/market-data/types";

function formatPrice(price: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(price);
}

function formatVolume(volume: number): string {
  if (volume >= 1_000_000_000) {
    return `${(volume / 1_000_000_000).toFixed(1)}B`;
  }
  if (volume >= 1_000_000) {
    return `${(volume / 1_000_000).toFixed(1)}M`;
  }
  if (volume >= 1_000) {
    return `${(volume / 1_000).toFixed(1)}K`;
  }
  return volume.toString();
}

function formatChange(change: number): string {
  const sign = change >= 0 ? "+" : "";
  return `${sign}${change.toFixed(2)}`;
}

function formatChangePercent(changePercent: number): string {
  const sign = changePercent >= 0 ? "+" : "";
  return `${sign}${changePercent.toFixed(2)}%`;
}

interface QuoteRowProps {
  symbol: string;
  quote: Quote | null;
  onRemove?: (symbol: string) => void;
  onClick?: (symbol: string) => void;
}

export function QuoteRow({ symbol, quote, onRemove, onClick }: QuoteRowProps) {
  const router = useRouter();
  const prevPriceRef = React.useRef<number | null>(null);
  const [flashClass, setFlashClass] = React.useState<string>("");

  // Flash animation when price changes
  React.useEffect(() => {
    if (!quote) return;
    const prevPrice = prevPriceRef.current;

    if (prevPrice !== null && prevPrice !== quote.price) {
      const isUp = quote.price > prevPrice;
      setFlashClass(isUp ? "flash-green" : "flash-red");
      const timer = setTimeout(() => setFlashClass(""), 600);
      prevPriceRef.current = quote.price;
      return () => clearTimeout(timer);
    }

    prevPriceRef.current = quote.price;
  }, [quote?.price]);

  const isPositive = quote ? quote.change >= 0 : true;
  const changeColor = isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400";

  function handleRowClick() {
    if (onClick) {
      onClick(symbol);
    } else {
      router.push(`/markets/${symbol}`);
    }
  }

  function handleRemoveClick(e: React.MouseEvent) {
    e.stopPropagation();
    onRemove?.(symbol);
  }

  return (
    <>
      <style>{`
        @keyframes flash-green {
          0% { background-color: transparent; }
          25% { background-color: rgba(34, 197, 94, 0.2); }
          100% { background-color: transparent; }
        }
        @keyframes flash-red {
          0% { background-color: transparent; }
          25% { background-color: rgba(239, 68, 68, 0.2); }
          100% { background-color: transparent; }
        }
        .flash-green { animation: flash-green 0.6s ease-out; }
        .flash-red { animation: flash-red 0.6s ease-out; }
      `}</style>
      <div
        role="row"
        className={cn(
          "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 cursor-pointer",
          "hover:bg-accent hover:text-accent-foreground transition-colors",
          flashClass
        )}
        onClick={handleRowClick}
      >
        {/* Symbol + Name */}
        <div className="flex flex-col min-w-0 flex-1">
          <span className="font-semibold text-sm leading-tight">{symbol}</span>
          {quote?.shortName && (
            <span className="text-xs text-muted-foreground truncate max-w-[110px]">
              {quote.shortName}
            </span>
          )}
        </div>

        {/* Volume */}
        <div className="hidden sm:block text-xs text-muted-foreground w-12 text-right">
          {quote ? formatVolume(quote.volume) : "—"}
        </div>

        {/* Change */}
        <div className={cn("text-xs w-20 text-right shrink-0", changeColor)}>
          {quote ? (
            <div className="flex flex-col items-end">
              <span>{formatChange(quote.change)}</span>
              <span>{formatChangePercent(quote.changePercent)}</span>
            </div>
          ) : (
            "—"
          )}
        </div>

        {/* Price */}
        <div className="text-sm font-semibold w-16 text-right shrink-0">
          {quote ? (
            <div className="flex items-center justify-end gap-1">
              {isPositive ? (
                <TrendingUp className="size-3 text-green-500 hidden md:block" />
              ) : (
                <TrendingDown className="size-3 text-red-500 hidden md:block" />
              )}
              {formatPrice(quote.price, quote.currency)}
            </div>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </div>

        {/* Remove button */}
        {onRemove && (
          <button
            type="button"
            onClick={handleRemoveClick}
            className={cn(
              "shrink-0 text-muted-foreground hover:text-destructive transition-colors",
              "opacity-0 group-hover:opacity-100 focus:opacity-100"
            )}
            aria-label={`Remove ${symbol}`}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </>
  );
}
