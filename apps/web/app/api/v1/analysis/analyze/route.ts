import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { rateLimit } from "@/lib/rate-limit";
import { getDecryptedOpenAiCredential } from "@/lib/services/ai-credentials";
import {
  AiAnalysisError,
  generateStockAnalysis,
  isAiAnalysisEnabled,
} from "@/lib/services/ai-analysis";
import { AnalyzeStockRequestSchema } from "@/lib/validations/analysis";

const MAX_BARS_FOR_AI = 120;
const MAX_NEWS_FOR_AI = 8;

function aiCredentialRequiredResponse() {
  return NextResponse.json(
    {
      error: "Connect an OpenAI API key before running AI analysis.",
      code: "AI_CREDENTIAL_REQUIRED",
      settingsUrl: "/settings/ai",
    },
    { status: 403 },
  );
}

function mapAiError(error: AiAnalysisError) {
  if (error.code === "missing_credential") return aiCredentialRequiredResponse();

  if (error.code === "disabled") {
    return NextResponse.json(
      { error: "AI analysis is currently disabled." },
      { status: 503 },
    );
  }

  return NextResponse.json(
    { error: "AI analysis failed. Please try again shortly." },
    { status: 502 },
  );
}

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

  if (!isAiAnalysisEnabled()) {
    return NextResponse.json(
      { error: "AI analysis is currently disabled." },
      { status: 503 },
    );
  }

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

  const credential = await getDecryptedOpenAiCredential(requestAuth.userId);
  if (!credential) return aiCredentialRequiredResponse();

  const { symbol, range, interval, planner } = parsed.data;

  try {
    const [quote, barsResult, news] = await Promise.all([
      marketDataService.getQuote(symbol),
      marketDataService.getBars(symbol, interval, range),
      marketDataService.getNews(symbol, MAX_NEWS_FOR_AI),
    ]);

    const bars = barsResult.bars.slice(-MAX_BARS_FOR_AI);
    const cappedNews = news.slice(0, MAX_NEWS_FOR_AI);

    const analysis = await generateStockAnalysis({
      credential,
      symbol,
      quote,
      bars,
      news: cappedNews,
      planner,
    });

    return NextResponse.json({
      analysis,
      dataContext: {
        symbol,
        range,
        interval,
        barsUsed: bars.length,
        newsUsed: cappedNews.length,
        quoteUpdatedAt: quote.updatedAt,
      },
    });
  } catch (err) {
    if (err instanceof AiAnalysisError) {
      console.error(
        `[POST /api/v1/analysis/analyze] AI analysis failed (${err.code})`,
        err.message,
      );
      return mapAiError(err);
    }

    console.error("[POST /api/v1/analysis/analyze] market data or unexpected failure", err);
    return NextResponse.json(
      { error: "Failed to prepare market data for analysis" },
      { status: 502 },
    );
  }
}
