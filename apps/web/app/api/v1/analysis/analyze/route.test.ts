import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
    getNews: vi.fn(),
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

vi.mock("@/lib/services/ai-credentials", () => ({
  getDecryptedOpenAiCredential: vi.fn(),
}));

vi.mock("@/lib/services/ai-analysis", async () => {
  const actual = await vi.importActual<typeof import("@/lib/services/ai-analysis")>(
    "@/lib/services/ai-analysis",
  );

  return {
    AiAnalysisError: actual.AiAnalysisError,
    generateStockAnalysis: vi.fn(),
    isAiAnalysisEnabled: vi.fn(() => true),
  };
});

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { rateLimit } from "@/lib/rate-limit";
import { getDecryptedOpenAiCredential } from "@/lib/services/ai-credentials";
import {
  AiAnalysisError,
  generateStockAnalysis,
  isAiAnalysisEnabled,
} from "@/lib/services/ai-analysis";
import { POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const rateLimitMock = rateLimit as ReturnType<typeof vi.fn>;
const credentialMock = getDecryptedOpenAiCredential as ReturnType<typeof vi.fn>;
const aiEnabledMock = isAiAnalysisEnabled as ReturnType<typeof vi.fn>;
const analysisMock = generateStockAnalysis as ReturnType<typeof vi.fn>;
const marketDataMock = marketDataService as unknown as {
  getQuote: ReturnType<typeof vi.fn>;
  getBars: ReturnType<typeof vi.fn>;
  getNews: ReturnType<typeof vi.fn>;
};

const credential = {
  provider: "OPENAI",
  apiKey: "sk-test12345678901234567890",
  model: "gpt-4o-mini",
  apiBaseUrl: "https://api.openai.com/v1",
  isEnabled: true,
};

const quote = {
  symbol: "AAPL",
  shortName: "Apple",
  longName: "Apple Inc.",
  price: 200,
  previousClose: 198,
  change: 2,
  changePercent: 1.01,
  open: 197,
  high: 201,
  low: 196,
  volume: 50_000_000,
  currency: "USD",
  exchange: "NASDAQ",
  exchangeName: "NasdaqGS",
  marketState: "REGULAR",
  updatedAt: "2026-08-31T12:00:00.000Z",
};

const analysis = {
  symbol: "AAPL",
  generatedAt: "2026-08-31T12:00:00.000Z",
  recommendation: "bullish",
  confidence: "medium",
  summary: "Constructive, but manage risk.",
  technicalSetup: ["Holding support."],
  newsSummary: ["Headlines are neutral."],
  keyLevels: { support: [190], resistance: [220] },
  entryConsiderations: ["Wait for confirmation."],
  riskManagement: ["Use a stop loss."],
  warnings: ["Markets can move against the plan."],
  disclaimer: "Educational analysis only, not financial advice.",
};

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/analysis/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/analysis/analyze", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1" });
    rateLimitMock.mockReturnValue(null);
    aiEnabledMock.mockReturnValue(true);
    credentialMock.mockResolvedValue(credential);
    marketDataMock.getQuote.mockResolvedValue(quote);
    marketDataMock.getBars.mockResolvedValue({
      bars: Array.from({ length: 130 }, (_, index) => ({
        time: 1_717_000_000 + index * 86_400,
        open: 190 + index,
        high: 191 + index,
        low: 189 + index,
        close: 190.5 + index,
        volume: 1_000_000 + index,
      })),
      meta: { symbol: "AAPL", currency: "USD", exchange: "NASDAQ", interval: "5m", range: "1mo" },
    });
    marketDataMock.getNews.mockResolvedValue([
      {
        uuid: "news-1",
        title: "Apple update",
        publisher: "Example",
        link: "https://example.com",
        publishedAt: "2026-08-31T12:00:00.000Z",
      },
    ]);
    analysisMock.mockResolvedValue(analysis);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(jsonRequest({ symbol: "AAPL" }));

    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid analysis request input", async () => {
    const res = await POST(jsonRequest({ symbol: "<script>" }));

    expect(res.status).toBe(400);
    expect(analysisMock).not.toHaveBeenCalled();
  });

  it("returns 403 when the user has not connected an OpenAI credential", async () => {
    credentialMock.mockResolvedValue(null);

    const res = await POST(jsonRequest({ symbol: "AAPL" }));
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body).toMatchObject({
      code: "AI_CREDENTIAL_REQUIRED",
      settingsUrl: "/settings/ai",
    });
  });

  it("returns 429 when rate limited", async () => {
    rateLimitMock.mockReturnValue(new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }));

    const res = await POST(jsonRequest({ symbol: "AAPL" }));

    expect(res.status).toBe(429);
    expect(credentialMock).not.toHaveBeenCalled();
  });

  it("returns 503 when AI analysis is disabled", async () => {
    aiEnabledMock.mockReturnValue(false);

    const res = await POST(jsonRequest({ symbol: "AAPL" }));

    expect(res.status).toBe(503);
    expect(credentialMock).not.toHaveBeenCalled();
  });

  it("rejects unsupported long-lookback analysis payloads before calling market data or AI", async () => {
    const res = await POST(jsonRequest({
      symbol: "MU.TO",
      range: "1y",
      interval: "1d",
      planner: {
        direction: "long",
        entryPrice: 42,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 46.2,
        stopLossPrice: 39.9,
        riskRewardRatio: 2,
      },
    }));

    expect(res.status).toBe(400);
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(marketDataMock.getBars).not.toHaveBeenCalled();
    expect(analysisMock).not.toHaveBeenCalled();
  });

  it("returns 502 when market data loading fails", async () => {
    marketDataMock.getQuote.mockRejectedValue(new Error("upstream"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(jsonRequest({ symbol: "AAPL" }));

    expect(res.status).toBe(502);
    expect(analysisMock).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("[POST /api/v1/analysis/analyze]"),
      expect.any(Error),
    );
    consoleSpy.mockRestore();
  });

  it("returns 502 when the AI provider fails", async () => {
    analysisMock.mockRejectedValue(new AiAnalysisError("provider_error", "provider down"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(jsonRequest({ symbol: "AAPL" }));

    expect(res.status).toBe(502);
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("[POST /api/v1/analysis/analyze] AI analysis failed (provider_error)"),
      "provider down",
    );
    consoleSpy.mockRestore();
  });

  it("returns structured analysis and capped data context on success", async () => {
    const res = await POST(jsonRequest({
      symbol: "aapl",
      range: "1mo",
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 200,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 220,
        stopLossPrice: 190,
        riskRewardRatio: 2,
      },
    }));
    const body = await res.json();

    expect(marketDataMock.getQuote).toHaveBeenCalledWith("AAPL");
    expect(marketDataMock.getBars).toHaveBeenCalledWith("AAPL", "5m", "1mo");
    expect(marketDataMock.getNews).toHaveBeenCalledWith("AAPL", 8);
    expect(analysisMock).toHaveBeenCalledWith(expect.objectContaining({
      credential,
      symbol: "AAPL",
      quote,
      bars: expect.arrayContaining([expect.objectContaining({ time: 1_717_000_000 + 10 * 86_400 })]),
      news: expect.any(Array),
      planner: expect.objectContaining({ entryPrice: 200 }),
    }));
    expect(analysisMock.mock.calls[0][0].bars).toHaveLength(120);
    expect(res.status).toBe(200);
    expect(body).toEqual({
      analysis,
      dataContext: {
        symbol: "AAPL",
        range: "1mo",
        interval: "5m",
        barsUsed: 120,
        newsUsed: 1,
        quoteUpdatedAt: "2026-08-31T12:00:00.000Z",
      },
    });
    expect(JSON.stringify(body)).not.toContain("sk-test");
  });
});
