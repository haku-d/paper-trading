import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";

// GET /api/v1/market/search?q=apple
export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") ?? "";

  if (!q.trim()) {
    return NextResponse.json(
      { error: "q query parameter is required", results: [] },
      { status: 400 }
    );
  }

  try {
    const results = await marketDataService.searchSymbols(q.trim());
    return NextResponse.json({ results });
  } catch (err) {
    console.error("[GET /api/v1/market/search]", err);
    return NextResponse.json(
      { error: "Failed to search symbols", results: [] },
      { status: 502 }
    );
  }
}
