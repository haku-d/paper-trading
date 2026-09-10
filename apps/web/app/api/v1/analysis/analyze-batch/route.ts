import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { AnalyzeStocksBatchRequestSchema } from "@/lib/validations/analysis";

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`analysis:analyze-batch:${requestAuth.userId}`, {
    limit: 3,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = AnalyzeStocksBatchRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid batch analysis request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { symbols, range, interval } = parsed.data;
  const results: Record<string, Awaited<ReturnType<typeof runShadowAnalysisForSymbol>>> = {};
  const errors: Record<string, string> = {};

  try {
    const account = await resolveAccount(requestAuth, request);

    for (const symbol of symbols) {
      try {
        results[symbol] = await runShadowAnalysisForSymbol({
          userId: requestAuth.userId,
          accountId: account?.id ?? null,
          symbol,
          range,
          interval,
        });
      } catch (err) {
        console.error(`[POST /api/v1/analysis/analyze-batch] failed for ${symbol}`, err);
        errors[symbol] = "Failed to prepare market data for analysis";
      }
    }

    return NextResponse.json({
      requested: symbols.length,
      completed: Object.keys(results).length,
      failed: Object.keys(errors).length,
      results,
      errors,
    });
  } catch (err) {
    console.error("[POST /api/v1/analysis/analyze-batch] account resolution failure", err);
    return NextResponse.json(
      { error: "Failed to prepare batch analysis" },
      { status: 502 },
    );
  }
}
