import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { authenticateRequest } from "@/lib/auth/request-auth";

// GET /api/v1/market/clock
export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const clock = await marketDataService.getMarketClock();
    return NextResponse.json(clock);
  } catch (err) {
    console.error("[GET /api/v1/market/clock]", err);
    return NextResponse.json(
      { error: "Failed to fetch market clock" },
      { status: 502 }
    );
  }
}
