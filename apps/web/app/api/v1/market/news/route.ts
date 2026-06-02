import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { SymbolSchema } from "@/lib/validations/common";

// GET /api/v1/market/news?symbol=AAPL&limit=10
export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const parsedSymbol = SymbolSchema.safeParse(searchParams.get("symbol") ?? "");
  const limit = Math.max(1, Math.min(Number(searchParams.get("limit") ?? "10"), 50));

  if (!parsedSymbol.success) {
    return NextResponse.json(
      { error: "Invalid or missing symbol query parameter", news: [] },
      { status: 400 },
    );
  }
  const symbol = parsedSymbol.data;

  try {
    const news = await marketDataService.getNews(symbol, limit);
    return NextResponse.json({ news });
  } catch (err) {
    console.error("[GET /api/v1/market/news]", err);
    return NextResponse.json(
      { error: "Failed to fetch news", news: [] },
      { status: 502 },
    );
  }
}
