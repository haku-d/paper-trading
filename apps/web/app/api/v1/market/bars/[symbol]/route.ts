import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { SymbolSchema } from "@/lib/validations/common";

// Valid Yahoo Finance intervals and ranges
const VALID_INTERVALS = new Set([
  "1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h",
  "1d", "5d", "1wk", "1mo", "3mo",
]);

const VALID_RANGES = new Set([
  "1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "ytd", "max",
]);

// GET /api/v1/market/bars/:symbol?interval=1d&range=1y
export async function GET(
  request: Request,
  { params }: { params: Promise<{ symbol: string }> }
) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { symbol: rawSymbol } = await params;
  const parsedSymbol = SymbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!parsedSymbol.success) {
    return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  }
  const symbol = parsedSymbol.data;

  const { searchParams } = new URL(request.url);
  const interval = searchParams.get("interval") ?? "1d";
  const range = searchParams.get("range") ?? "1y";

  if (!VALID_INTERVALS.has(interval)) {
    return NextResponse.json(
      {
        error: `Invalid interval "${interval}". Valid values: ${[...VALID_INTERVALS].join(", ")}`,
      },
      { status: 400 }
    );
  }

  if (!VALID_RANGES.has(range)) {
    return NextResponse.json(
      {
        error: `Invalid range "${range}". Valid values: ${[...VALID_RANGES].join(", ")}`,
      },
      { status: 400 }
    );
  }

  try {
    const { bars, meta } = await marketDataService.getBars(symbol, interval, range);
    return NextResponse.json({ bars, meta });
  } catch (err) {
    console.error(`[GET /api/v1/market/bars/${symbol}]`, err);
    return NextResponse.json(
      { error: `Failed to fetch bars for ${symbol}` },
      { status: 502 }
    );
  }
}
