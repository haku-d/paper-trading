import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SymbolDetailClient } from "./SymbolDetailClient";
import { type Quote, type MarketState } from "@/lib/market-data/types";
import { marketDataService } from "@/lib/market-data/market-data-service";

interface SymbolPageProps {
  params: Promise<{ symbol: string }>;
}

async function fetchSnapshot(symbol: string): Promise<Quote | null> {
  try {
    // Call the service directly — no HTTP round-trip needed in a server component
    return await marketDataService.getQuote(symbol);
  } catch {
    return null;
  }
}

function getMarketStateBadge(state: MarketState) {
  const variants: Record<
    MarketState,
    { label: string; variant: "success" | "warning" | "secondary" }
  > = {
    REGULAR: { label: "REGULAR", variant: "success" },
    PRE: { label: "PRE-MARKET", variant: "warning" },
    PREPRE: { label: "PRE-MARKET", variant: "warning" },
    POST: { label: "AFTER-HOURS", variant: "warning" },
    POSTPOST: { label: "AFTER-HOURS", variant: "warning" },
    CLOSED: { label: "CLOSED", variant: "secondary" },
    HALTED: { label: "HALTED", variant: "warning" },
  };
  return variants[state] ?? { label: state, variant: "secondary" };
}

export default async function SymbolPage({ params }: SymbolPageProps) {
  const { symbol } = await params;
  const upperSymbol = symbol.toUpperCase();

  const quote = await fetchSnapshot(upperSymbol);

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Back link + title */}
      <div className="space-y-1">
        <Link
          href="/markets"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="size-4" />
          Back to Markets
        </Link>

        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              {upperSymbol}
              {quote?.shortName && (
                <span className="ml-3 text-lg font-normal text-muted-foreground">
                  — {quote.shortName}
                </span>
              )}
            </h1>
            {quote?.longName && quote.longName !== quote.shortName && (
              <p className="text-sm text-muted-foreground mt-0.5">
                {quote.longName}
              </p>
            )}
          </div>

          {quote && (
            <div className="flex items-center gap-2 shrink-0">
              <Badge variant="outline" className="text-xs">
                {quote.exchangeName || quote.exchange}
              </Badge>
              <Badge
                variant={getMarketStateBadge(quote.marketState).variant}
                className="text-xs"
              >
                {getMarketStateBadge(quote.marketState).label}
              </Badge>
            </div>
          )}
        </div>
      </div>

      {/* Client-side interactive portion */}
      <SymbolDetailClient symbol={upperSymbol} initialQuote={quote} />
    </div>
  );
}
