"use client";

import useSWR from "swr";
import { cn } from "@/lib/utils";
import { type MarketClock } from "@/lib/market-data/types";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function getMarketLabel(clock: MarketClock | undefined): string {
  if (!clock) return "Loading...";
  if (clock.isOpen) return "Market Open";
  const s = clock.state?.toUpperCase() ?? "";
  if (s === "PRE" || s === "PREPRE") return "Pre-Market";
  if (s === "POST" || s === "POSTPOST") return "After-Hours";
  return "Market Closed";
}

function getDotColor(clock: MarketClock | undefined): string {
  if (!clock) return "bg-muted-foreground";
  if (clock.isOpen) return "bg-green-500";
  const s = clock.state?.toUpperCase() ?? "";
  if (s === "PRE" || s === "PREPRE" || s === "POST" || s === "POSTPOST") {
    return "bg-yellow-500";
  }
  return "bg-red-500";
}

function formatEasternTime(isoString: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(new Date(isoString));
  } catch {
    return "";
  }
}

interface MarketClockProps {
  className?: string;
}

export function MarketClock({ className }: MarketClockProps) {
  const { data } = useSWR<{ clock: MarketClock }>(
    "/api/v1/market/clock",
    fetcher,
    { refreshInterval: 30_000 }
  );

  const clock = data?.clock;
  const label = getMarketLabel(clock);
  const dotColor = getDotColor(clock);
  const timeStr = clock?.currentTime ? formatEasternTime(clock.currentTime) : "";

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground",
        className
      )}
    >
      <span
        className={cn(
          "inline-block size-2 rounded-full shrink-0",
          dotColor,
          clock?.isOpen && "animate-pulse"
        )}
      />
      <span className="font-medium text-foreground">{label}</span>
      {timeStr && (
        <span className="text-xs text-muted-foreground hidden sm:block">
          {timeStr} ET
        </span>
      )}
    </div>
  );
}
