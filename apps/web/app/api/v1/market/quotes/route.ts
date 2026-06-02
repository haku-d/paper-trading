import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { SymbolSchema } from "@/lib/validations/common";

// GET /api/v1/market/quotes?symbols=AAPL,MSFT,...
export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const symbolsParam = searchParams.get("symbols") ?? "";

  if (!symbolsParam.trim()) {
    return NextResponse.json(
      { error: "symbols query parameter is required", quotes: [] },
      { status: 400 }
    );
  }

  const symbols = symbolsParam
    .split(",")
    .map((s) => SymbolSchema.safeParse(s))
    .filter((result) => result.success)
    .map((result) => result.data)
    .filter(Boolean)
    .slice(0, 50); // max 50 symbols per request

  if (symbols.length === 0) {
    return NextResponse.json(
      { error: "No valid symbols provided", quotes: [] },
      { status: 400 }
    );
  }

  try {
    const quotes = await marketDataService.getQuotes(symbols);
    return NextResponse.json({ quotes });
  } catch (err) {
    console.error("[GET /api/v1/market/quotes]", err);
    return NextResponse.json(
      { error: "Failed to fetch quotes", quotes: [] },
      { status: 500 }
    );
  }
}
