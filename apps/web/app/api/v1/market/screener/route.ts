import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { rateLimit } from "@/lib/rate-limit";
import {
  getDayTradingScannerItems,
  getProfileActivityScannerItems,
} from "@/lib/trading-engine/market-active-symbols";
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
    mode: searchParams.get("mode") ?? undefined,
    minRelativeVolume: searchParams.get("minRelativeVolume") ?? undefined,
    minAverageDailyVolume: searchParams.get("minAverageDailyVolume") ?? undefined,
    minPrice: searchParams.get("minPrice") ?? undefined,
    maxPrice: searchParams.get("maxPrice") ?? undefined,
    minAtrPercent: searchParams.get("minAtrPercent") ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid screener query", details: parsed.error.flatten(), items: [] },
      { status: 400 },
    );
  }

  const {
    screen,
    region,
    limit,
    mode,
    minRelativeVolume,
    minAverageDailyVolume,
    minPrice,
    maxPrice,
    minAtrPercent,
  } = parsed.data;
  const dayTradingCriteria = {
    minRelativeVolume,
    minAverageDailyVolume,
    minPrice,
    maxPrice,
    minAtrPercent,
  };

  try {
    if (mode === "profile_activity") {
      const account = await resolveAccount(requestAuth, request);
      const items = await getProfileActivityScannerItems({
        userId: requestAuth.userId,
        accountId: account?.id,
        limit,
      });

      return NextResponse.json({
        screen,
        region,
        mode,
        generatedAt: new Date().toISOString(),
        items,
        provider: {
          name: "yahoo-finance",
          delayed: true,
          disclaimer:
            "Scanner rows are filtered by the active trading-profile mandate. Market data may be delayed or unavailable and is provided for informational use only.",
        },
      });
    }

    if (mode === "day_trading") {
      const items = await getDayTradingScannerItems({ limit, criteria: dayTradingCriteria });

      return NextResponse.json({
        screen,
        region,
        mode,
        generatedAt: new Date().toISOString(),
        items,
        criteria: {
          minRelativeVolume,
          minAverageDailyVolume,
          minPrice,
          maxPrice,
          minAtrPercent,
        },
        provider: {
          name: "yahoo-finance",
          delayed: true,
          disclaimer:
            "Day-trading scanner uses delayed Yahoo Finance data and is provided for informational use only.",
        },
      });
    }

    const items = await marketDataService.getMostActiveSymbols(limit);

    return NextResponse.json({
      screen,
      region,
      mode,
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
