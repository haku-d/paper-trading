"use client";

import * as React from "react";
import { Search, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { type SearchResult } from "@/lib/market-data/types";

interface SymbolSearchProps {
  onSelect: (symbol: string, shortName: string) => void;
  id?: string;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  onCancel?: () => void;
  recentSymbols?: string[];
}

export function SymbolSearch({
  onSelect,
  id,
  placeholder = "Search symbols...",
  className,
  autoFocus = false,
  onCancel,
  recentSymbols = [],
}: SymbolSearchProps) {
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isOpen, setIsOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!autoFocus) return;

    inputRef.current?.focus();
    if (recentSymbols.length > 0) setIsOpen(true);
  }, [autoFocus, recentSymbols.length]);

  // Debounced search
  React.useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      setIsOpen(recentSymbols.length > 0 && document.activeElement === inputRef.current);
      return;
    }

    setIsLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/market/search?q=${encodeURIComponent(query.trim())}`
        );
        if (res.ok) {
          const data = await res.json();
          setResults(data.results ?? []);
          setIsOpen(true);
        }
      } catch {
        setResults([]);
      } finally {
        setIsLoading(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [query, recentSymbols.length]);

  // Close on outside click
  React.useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
        onCancel?.();
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [onCancel]);

  function handleSelect(result: SearchResult) {
    onSelect(result.symbol, result.shortName || result.longName);
    setQuery("");
    setResults([]);
    setIsOpen(false);
    inputRef.current?.blur();
  }

  function handleClear() {
    setQuery("");
    setResults([]);
    setIsOpen(false);
    inputRef.current?.focus();
  }

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          id={id}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (results.length > 0 || (!query.trim() && recentSymbols.length > 0)) setIsOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setQuery("");
              setResults([]);
              setIsOpen(false);
              e.currentTarget.blur();
              onCancel?.();
            }
          }}
          placeholder={placeholder}
          className={cn(
            "border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50",
            "flex h-8 w-full rounded-md border px-2.5 py-1 pl-8 pr-8 text-xs shadow-xs outline-none transition-[color,box-shadow]",
            "focus-visible:ring-[3px]"
          )}
        />
        {isLoading && (
          <Loader2 className="absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
        {!isLoading && query && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
            <span className="sr-only">Clear</span>
          </button>
        )}
      </div>

      {isOpen && (
        <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-64 overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md">
          {!query.trim() ? (
            <div className="py-2">
              <p className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Recent symbols
              </p>
              <ul role="listbox">
                {recentSymbols.map((symbol) => (
                  <li key={symbol}>
                    <button
                      type="button"
                      role="option"
                      className="flex w-full items-center px-2.5 py-1.5 text-left text-xs font-semibold transition-colors hover:bg-accent hover:text-accent-foreground"
                      onClick={() => {
                        onSelect(symbol, "");
                        setQuery("");
                        setResults([]);
                        setIsOpen(false);
                        inputRef.current?.blur();
                      }}
                    >
                      {symbol}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : results.length === 0 && !isLoading ? (
            <div className="px-2.5 py-5 text-center text-xs text-muted-foreground">
              No results found
            </div>
          ) : (
            <ul role="listbox">
              {results.map((r) => (
                <li key={r.symbol}>
                  <button
                    type="button"
                    role="option"
                    className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                    onClick={() => handleSelect(r)}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold shrink-0">{r.symbol}</span>
                      <span className="truncate text-muted-foreground">
                        {r.shortName || r.longName}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {r.exchangeDisplay || r.exchange}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
