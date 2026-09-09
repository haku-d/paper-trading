import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { rateLimit } from "@/lib/rate-limit";
import { ScreenerQuerySchema } from "@/lib/validations/market";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`market:screener:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const { searchParams } = new URL(request.url);
  const parsed = ScreenerQuerySchema.safeParse({
    screen: searchParams.get("screen") ?? undefined,
    region: searchParams.get("region") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid screener query", details: parsed.error.flatten(), items: [] },
      { status: 400 },
    );
  }

  const { screen, region, limit } = parsed.data;

  try {
    const items = await marketDataService.getMostActiveSymbols(limit);

    return NextResponse.json({
      screen,
      region,
      generatedAt: new Date().toISOString(),
      items,
      provider: {
        name: "yahoo-finance",
        delayed: true,
        disclaimer:
          "Market screener data may be delayed or unavailable and is provided for informational use only.",
      },
    });
  } catch (err) {
    console.error("[GET /api/v1/market/screener]", err);
    return NextResponse.json(
      { error: "Failed to fetch screener results", items: [] },
      { status: 502 },
    );
  }
}
