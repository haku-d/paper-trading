import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import {
  buildOpenAiCompatibleUrl,
  getDecryptedOpenAiCredential,
} from "@/lib/services/ai-credentials";
import { SymbolNewsRequestSchema } from "@/lib/validations/analysis";

const WEB_SEARCH_TIMEOUT_MS = 15_000;

interface NewsSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function getEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function extractProviderError(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;

  const record = payload as Record<string, unknown>;
  if (typeof record.error === "string") return record.error;
  if (record.error && typeof record.error === "object") {
    const error = record.error as Record<string, unknown>;
    if (typeof error.message === "string") return error.message;
  }
  if (typeof record.message === "string") return record.message;

  return null;
}

function normalizeResults(value: unknown): NewsSearchResult[] {
  if (!Array.isArray(value)) return [];

  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const record = item as Record<string, unknown>;
      const title = typeof record.title === "string" ? record.title.trim() : "";
      const url = typeof record.url === "string" ? record.url.trim() : "";
      const snippet = typeof record.snippet === "string" ? record.snippet.trim() : "";

      if (!title || !url) return null;
      return { title, url, snippet };
    })
    .filter((item): item is NewsSearchResult => item !== null);
}

function buildNewsQuery(input: {
  symbol: string;
  companyName?: string;
  sectors?: string[];
}): string {
  const context = [input.companyName, input.symbol, ...(input.sectors ?? [])]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");

  return `Latest stock market news headlines about ${context}`;
}

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`analysis:news:${requestAuth.userId}`, {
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

  const parsed = SymbolNewsRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid news request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const credential = await getDecryptedOpenAiCredential(requestAuth.userId);
    const apiKey = getEnv("WEB_SEARCH_API_KEY") ?? credential?.apiKey;
    const apiBaseUrl = getEnv("WEB_SEARCH_API_BASE_URL") ?? credential?.apiBaseUrl;
    const model = getEnv("WEB_SEARCH_MODEL") ?? "minimax";

    if (!apiKey || !apiBaseUrl) {
      return NextResponse.json(
        {
          error: "Connect an OpenAI-compatible credential or configure WEB_SEARCH_API_KEY and WEB_SEARCH_API_BASE_URL before fetching news.",
          settingsUrl: "/settings/ai",
        },
        { status: 422 },
      );
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), WEB_SEARCH_TIMEOUT_MS);

    try {
      const upstream = await fetch(buildOpenAiCompatibleUrl(apiBaseUrl, "search"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          query: buildNewsQuery(parsed.data),
          search_type: "web",
          max_results: parsed.data.maxResults,
        }),
        signal: controller.signal,
      });

      const payload = await upstream.json().catch(() => null) as unknown;
      if (!upstream.ok) {
        return NextResponse.json(
          { error: extractProviderError(payload) ?? "News search provider request failed" },
          { status: upstream.status === 401 || upstream.status === 403 ? upstream.status : 502 },
        );
      }

      const results = normalizeResults((payload as { results?: unknown } | null)?.results);
      return NextResponse.json({
        symbol: parsed.data.symbol,
        query: buildNewsQuery(parsed.data),
        fetchedAt: new Date().toISOString(),
        results,
      });
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return NextResponse.json({ error: "News search request timed out" }, { status: 504 });
    }

    console.error("[POST /api/v1/analysis/news]", error);
    return NextResponse.json(
      { error: "Failed to fetch latest news" },
      { status: 502 },
    );
  }
}
