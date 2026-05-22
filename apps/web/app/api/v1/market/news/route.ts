import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";

// GET /api/v1/market/news?symbol=AAPL&limit=10
export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const symbol = searchParams.get("symbol")?.trim().toUpperCase() ?? "";
  const limit = Math.max(1, Math.min(Number(searchParams.get("limit") ?? "10"), 50));

  if (!symbol) {
    return NextResponse.json(
      { error: "symbol query parameter is required", news: [] },
      { status: 400 },
    );
  }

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
