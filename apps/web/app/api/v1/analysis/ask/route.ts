import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { getDecryptedOpenAiCredential } from "@/lib/services/ai-credentials";
import { AiAnalysisError, askStockQuestion } from "@/lib/services/ai-analysis";
import { AskStockQuestionRequestSchema } from "@/lib/validations/analysis";

const MAX_NEWS_FOR_AI_QUESTION = 6;
const MAX_BARS_FOR_AI_QUESTION = 80;

function errorResponseForAiError(error: AiAnalysisError) {
  if (error.code === "missing_credential") {
    return NextResponse.json(
      {
        error: "Connect an OpenAI credential before asking AI about a symbol.",
        settingsUrl: "/settings/ai",
      },
      { status: 422 },
    );
  }

  if (error.code === "disabled") {
    return NextResponse.json({ error: "AI analysis is disabled." }, { status: 503 });
  }

  if (error.code === "timeout") {
    return NextResponse.json({ error: "AI request timed out. Please try again." }, { status: 504 });
  }

  if (
    error.code === "provider_error" &&
    /status 429|no credits|quota|rate limit/i.test(error.message)
  ) {
    return NextResponse.json(
      {
        error: "OpenAI API quota or billing credits are unavailable. ChatGPT subscriptions do not cover direct API calls from this app; add OpenAI Platform credits or connect a funded API credential.",
        settingsUrl: "/settings/ai",
      },
      { status: 402 },
    );
  }

  return NextResponse.json({ error: error.message }, { status: 502 });
}

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`analysis:ask:${requestAuth.userId}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = AskStockQuestionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid AI question request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { symbol, question, range, interval } = parsed.data;

  try {
    const [credential, quote, barsResult, news] = await Promise.all([
      getDecryptedOpenAiCredential(requestAuth.userId),
      marketDataService.getQuote(symbol),
      marketDataService.getBars(symbol, interval, range),
      marketDataService.getNews(symbol, MAX_NEWS_FOR_AI_QUESTION),
    ]);

    const answer = await askStockQuestion({
      credential,
      symbol,
      question,
      quote,
      bars: barsResult.bars.slice(-MAX_BARS_FOR_AI_QUESTION),
      news: news.slice(0, MAX_NEWS_FOR_AI_QUESTION),
    });

    return NextResponse.json({ answer });
  } catch (error) {
    if (error instanceof AiAnalysisError) return errorResponseForAiError(error);

    console.error("[POST /api/v1/analysis/ask]", error);
    return NextResponse.json(
      { error: "Failed to prepare symbol context for AI" },
      { status: 502 },
    );
  }
}
