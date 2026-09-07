import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { AnalyzeStockRequestSchema } from "@/lib/validations/analysis";

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`analysis:analyze:${requestAuth.userId}`, {
    limit: 10,
    windowMs: 60_000,
  });
  if (limited) return limited;


  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = AnalyzeStockRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid analysis request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { symbol, range, interval, planner } = parsed.data;

  try {
    const account = await resolveAccount(requestAuth, request);
    const result = await runShadowAnalysisForSymbol({
      userId: requestAuth.userId,
      accountId: account?.id ?? null,
      symbol,
      range,
      interval,
      planner,
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("[POST /api/v1/analysis/analyze] market data or rules analysis failure", err);
    return NextResponse.json(
      { error: "Failed to prepare market data for analysis" },
      { status: 502 },
    );
  }
}
