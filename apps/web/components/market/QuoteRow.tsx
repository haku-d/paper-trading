"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { type Quote } from "@/lib/market-data/types";

function formatPrice(price: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(price);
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
  selected?: boolean;
  onRemove?: (symbol: string) => void;
  onClick?: (symbol: string) => void;
}

export function QuoteRow({
  symbol,
  quote,
  selected = false,
  onRemove,
  onClick,
}: QuoteRowProps) {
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

  function handleRowKeyDown(e: React.KeyboardEvent) {
    if (e.target !== e.currentTarget) return;

    if (e.key === "Enter") {
      handleRowClick();
    }

    if (e.key === " ") {
      e.preventDefault();
      handleRowClick();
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
        tabIndex={0}
        aria-selected={selected}
        className={cn(
          "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 cursor-pointer outline-none",
          "hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring transition-colors",
          selected && "bg-accent text-accent-foreground",
          flashClass
        )}
        onClick={handleRowClick}
        onKeyDown={handleRowKeyDown}
      >
        {/* Symbol */}
        <div className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold leading-tight">
            {symbol}
          </span>
        </div>

        {/* Last */}
        <div className="w-16 shrink-0 text-right text-sm font-semibold">
          {quote ? formatPrice(quote.price) : (
            <span className="text-muted-foreground">—</span>
          )}
        </div>

        {/* Chg */}
        <div className={cn("w-16 shrink-0 text-right text-xs", changeColor)}>
          {quote ? formatChange(quote.change) : "—"}
        </div>

        {/* Chg% */}
        <div className={cn("w-16 shrink-0 text-right text-xs", changeColor)}>
          {quote ? formatChangePercent(quote.changePercent) : "—"}
        </div>

        {/* Remove button */}
        {onRemove && (
          <button
            type="button"
            onClick={handleRemoveClick}
            className={cn(
              "shrink-0 text-muted-foreground hover:text-destructive transition-colors",
              "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100"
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
