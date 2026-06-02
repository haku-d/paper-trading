import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { SymbolSchema } from "@/lib/validations/common";

// GET /api/v1/market/snapshot/:symbol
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

  try {
    const snapshot = await marketDataService.getQuote(symbol);
    return NextResponse.json({ snapshot });
  } catch (err) {
    console.error(`[GET /api/v1/market/snapshot/${symbol}]`, err);
    return NextResponse.json(
      { error: `Failed to fetch snapshot for ${symbol}` },
      { status: 502 }
    );
  }
}
