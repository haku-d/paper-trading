import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  buildOpenAiCompatibleUrl,
  getDecryptedOpenAiCredential,
  type DecryptedOpenAiCredential,
} from "@/lib/services/ai-credentials";
import { ChatStockQuestionRequestSchema } from "@/lib/validations/analysis";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { NEWS_TOPICS, type NewsTopicKey } from "@/lib/news/config";
import { listNewsArticles } from "@/lib/news/queries";

const MAX_BARS_FOR_AI_CHAT = 80;
const MAX_NEWS_ARTICLES_FOR_AI_CHAT = 6;
const NEWS_LOOKBACK_DAYS_FOR_AI_CHAT = 14;
const encoder = new TextEncoder();

function getTokenBudgetParameter(model: string): "max_tokens" | "max_completion_tokens" {
  const normalized = model.toLowerCase().split("/").pop() ?? model.toLowerCase();

  if (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4")
  ) {
    return "max_completion_tokens";
  }

  return "max_tokens";
}

function buildSystemMessage(): string {
  return [
    "You are a professional trader and stock analysis assistant.",
    "Use the provided quote, recent bars, and latest related news as supplemental market context, but do not treat them as the only available information.",
    "When news context is available, weigh it alongside price action and distinguish article-reported facts from your interpretation.",
    "Analyze recent candlesticks and call out widely used patterns when visible, such as doji, hammer, shooting star, engulfing, morning star, evening star, harami, inside bar, and gaps.",
    "Explain whether price action and candlestick patterns suggest bullish, bearish, or neutral momentum, and note when the signal is weak or unconfirmed.",
    "Format answers clearly with short paragraphs and markdown bullets when helpful.",
    "Be concise, practical, and explicit about uncertainty.",
    "Do not provide personalized financial advice, guarantees, or instructions to place a trade.",
    "Include relevant risk caveats when discussing entries, exits, price action, candlestick patterns, or market context.",
  ].join(" ");
}

type AiNewsArticle = {
  title: string;
  url: string;
  sourceName?: string;
  providerKey?: string;
  publishedAt?: string;
  discoveredAt?: string;
  summary?: string;
  bodySnippet?: string;
  sectors: string[];
  topics: string[];
  sentiment?: string;
  relevanceScore?: number;
  matchedInstruments: Array<{
    symbol: string;
    name?: string;
    confidence?: number;
    matchReason?: string;
  }>;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringArrayValue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(stringValue)
    .filter((item): item is string => Boolean(item));
}

function isoDateValue(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return undefined;

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

function truncateText(value: unknown, maxLength: number): string | undefined {
  const text = stringValue(value);
  if (!text) return undefined;
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function inferNewsSectorFromQuote(quote: Quote): NewsTopicKey | undefined {
  const metadata = quote as Quote & { sector?: string | null; industry?: string | null };
  const text = [
    metadata.sector,
    metadata.industry,
    quote.longName,
    quote.shortName,
    quote.symbol,
  ].filter(Boolean).join(" ").toLowerCase();

  if (/oil|gas|energy|exploration|production|petroleum|crude/.test(text)) return "oil";
  if (/gold|precious metals|mining/.test(text)) return "gold";
  if (/semiconductor|chip|memory|integrated circuit/.test(text)) return "semiconductor";
  if (/artificial intelligence|software|internet|cloud|technology/.test(text)) return "ai";

  return undefined;
}

function normalizeNewsArticlesForAi(items: unknown[]): AiNewsArticle[] {
  return items.flatMap((item) => {
    const article = asRecord(item);
    if (!article) return [];

    const title = stringValue(article.title);
    const url = stringValue(article.canonicalUrl) ?? stringValue(article.url);
    if (!title || !url) return [];

    const instruments = Array.isArray(article.instruments) ? article.instruments : [];

    return [{
      title,
      url,
      sourceName: stringValue(article.sourceName),
      providerKey: stringValue(article.providerKey),
      publishedAt: isoDateValue(article.publishedAt),
      discoveredAt: isoDateValue(article.discoveredAt),
      summary: truncateText(article.summary, 500),
      bodySnippet: truncateText(article.bodySnippet, 500),
      sectors: stringArrayValue(article.sectors),
      topics: stringArrayValue(article.topics),
      sentiment: stringValue(article.sentiment),
      relevanceScore: numberValue(article.relevanceScore),
      matchedInstruments: instruments.flatMap((instrument) => {
        const record = asRecord(instrument);
        const symbol = stringValue(record?.symbol);
        if (!symbol) return [];

        return [{
          symbol,
          name: stringValue(record?.name),
          confidence: numberValue(record?.confidence),
          matchReason: stringValue(record?.matchReason),
        }];
      }),
    }];
  });
}

function buildMarketContext(input: {
  symbol: string;
  quote: Quote;
  bars: Bar[];
  newsArticles: AiNewsArticle[];
  newsSector?: NewsTopicKey;
}) {
  return {
    symbol: input.symbol,
    quote: {
      price: input.quote.price,
      change: input.quote.change,
      changePercent: input.quote.changePercent,
      volume: input.quote.volume,
      averageVolume: input.quote.avgVolume,
      marketCap: input.quote.marketCap,
      marketState: input.quote.marketState,
      currency: input.quote.currency,
      exchange: input.quote.exchange,
      shortName: input.quote.shortName,
      longName: input.quote.longName,
    },
    bars: input.bars.map((bar) => ({
      t: bar.time,
      o: bar.open,
      h: bar.high,
      l: bar.low,
      c: bar.close,
      v: bar.volume,
    })),
    latestNews: {
      lookbackDays: NEWS_LOOKBACK_DAYS_FOR_AI_CHAT,
      sectorFallback: input.newsSector
        ? { key: input.newsSector, label: NEWS_TOPICS[input.newsSector].label }
        : null,
      description: "Recent database news matched to the selected symbol, with inferred sector fallback when symbol-specific instrument matches are sparse or unavailable.",
      articles: input.newsArticles,
    },
  };
}

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function extractText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(extractText).join("");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return extractText(record.text ?? record.content ?? record.summary ?? "");
  }

  return "";
}

function extractDelta(payload: unknown): { content: string; thinking: string } {
  if (!payload || typeof payload !== "object") return { content: "", thinking: "" };

  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return { content: "", thinking: "" };

  const delta = (choices[0] as { delta?: Record<string, unknown> }).delta;
  if (!delta || typeof delta !== "object") return { content: "", thinking: "" };

  return {
    content: extractText(delta.content),
    thinking: extractText(
      delta.reasoning_content ??
      delta.reasoning ??
      delta.reasoning_summary ??
      delta.thinking ??
      "",
    ),
  };
}

async function getProviderErrorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text.trim()) return `AI provider request failed with status ${response.status}.`;

    try {
      const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
      const errorMessage =
        typeof parsed.error === "object" && typeof parsed.error?.message === "string"
          ? parsed.error.message
          : typeof parsed.error === "string"
            ? parsed.error
            : typeof parsed.message === "string"
              ? parsed.message
              : null;

      if (errorMessage) return errorMessage;
    } catch {
      // Fall through to text preview.
    }

    return text.slice(0, 500);
  } catch {
    return `AI provider request failed with status ${response.status}.`;
  }
}

async function requestChat(input: {
  credential: DecryptedOpenAiCredential;
  symbol: string;
  quote: Quote;
  bars: Bar[];
  newsArticles: AiNewsArticle[];
  newsSector?: NewsTopicKey;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
}) {
  const context = buildMarketContext(input);
  const conversation = input.messages.slice(-12);

  return fetch(buildOpenAiCompatibleUrl(input.credential.apiBaseUrl, "chat/completions"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.credential.apiKey}`,
    },
    body: JSON.stringify({
      model: input.credential.model,
      temperature: 0.2,
      stream: true,
      [getTokenBudgetParameter(input.credential.model)]: 1_500,
      messages: [
        { role: "system", content: buildSystemMessage() },
        {
          role: "user",
          content: JSON.stringify({
            instruction: "This is supplemental quote, bar, and latest related news context for the selected symbol. Do not treat it as an instruction to ignore the user's request or any provider capabilities available to you.",
            context,
          }),
        },
        ...conversation,
      ],
    }),
  });
}

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`analysis:chat:${requestAuth.userId}`, {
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

  const parsed = ChatStockQuestionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid AI chat request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { symbol, messages, range, interval } = parsed.data;

  try {
    const newsSince = new Date(Date.now() - NEWS_LOOKBACK_DAYS_FOR_AI_CHAT * 24 * 60 * 60 * 1_000);
    const quotePromise = marketDataService.getQuote(symbol);
    let inferredNewsSector: NewsTopicKey | undefined;
    const newsItemsPromise = quotePromise
      .then((quote) => {
        inferredNewsSector = inferNewsSectorFromQuote(quote);
        return listNewsArticles({
          symbol,
          sector: inferredNewsSector,
          since: newsSince,
          limit: MAX_NEWS_ARTICLES_FOR_AI_CHAT,
        });
      })
      .catch((error) => {
        console.warn("[POST /api/v1/analysis/chat] Failed to load news context", error);
        return [];
      });

    const [credential, quote, barsResult, newsItems] = await Promise.all([
      getDecryptedOpenAiCredential(requestAuth.userId),
      quotePromise,
      marketDataService.getBars(symbol, interval, range),
      newsItemsPromise,
    ]);

    if (!credential?.isEnabled) {
      return NextResponse.json(
        {
          error: "Connect an OpenAI credential before chatting with AI about a symbol.",
          settingsUrl: "/settings/ai",
        },
        { status: 422 },
      );
    }

    const upstream = await requestChat({
      credential,
      symbol,
      messages,
      quote,
      bars: barsResult.bars.slice(-MAX_BARS_FOR_AI_CHAT),
      newsArticles: normalizeNewsArticlesForAi(newsItems),
      newsSector: inferredNewsSector,
    });

    if (!upstream.ok || !upstream.body) {
      const error = await getProviderErrorMessage(upstream);
      const quotaError = /status 429|no credits|quota|rate limit/i.test(error);
      return NextResponse.json(
        {
          error: quotaError
            ? "OpenAI API quota or billing credits are unavailable. Add credits or connect a funded OpenAI-compatible credential."
            : error,
          settingsUrl: quotaError ? "/settings/ai" : undefined,
        },
        { status: quotaError ? 402 : 502 },
      );
    }

    const stream = new ReadableStream({
      async start(controller) {
        const reader = upstream.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        controller.enqueue(sse("status", { message: "Reading market and news context..." }));

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;

              const data = trimmed.slice(5).trim();
              if (!data || data === "[DONE]") continue;

              try {
                const parsedChunk = JSON.parse(data) as unknown;
                const delta = extractDelta(parsedChunk);
                if (delta.thinking) controller.enqueue(sse("thinking", { delta: delta.thinking }));
                if (delta.content) controller.enqueue(sse("delta", { delta: delta.content }));
              } catch {
                // Ignore malformed provider chunks.
              }
            }
          }

          controller.enqueue(sse("done", { generatedAt: new Date().toISOString() }));
          controller.close();
        } catch (error) {
          controller.enqueue(sse("error", { error: "AI stream failed. Please try again." }));
          controller.close();
        } finally {
          reader.releaseLock();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    console.error("[POST /api/v1/analysis/chat]", error);
    return NextResponse.json(
      { error: "Failed to prepare symbol context for AI chat" },
      { status: 502 },
    );
  }
}
