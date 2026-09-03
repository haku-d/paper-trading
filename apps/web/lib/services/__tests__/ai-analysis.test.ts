import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AiAnalysisError,
  generateStockAnalysis,
} from "@/lib/services/ai-analysis";
import { type GenerateStockAnalysisInput } from "@/lib/services/ai-analysis";

const validAnalysis = {
  symbol: "AAPL",
  generatedAt: "2026-08-31T12:00:00.000Z",
  recommendation: "bullish",
  confidence: "medium",
  summary: "Price action is constructive but risk should be controlled.",
  technicalSetup: ["Price is holding above recent support."],
  newsSummary: ["Headlines are broadly neutral."],
  keyLevels: {
    support: [190],
    resistance: [220],
  },
  entryConsiderations: ["Avoid chasing extended moves."],
  riskManagement: ["Use a predefined stop loss."],
  warnings: ["Market conditions can change quickly."],
  disclaimer: "Educational analysis only, not financial advice.",
};

const baseInput: GenerateStockAnalysisInput = {
  credential: {
    provider: "OPENAI",
    apiKey: "sk-test12345678901234567890",
    model: "gpt-4o-mini",
    apiBaseUrl: "https://openrouter.ai/api/v1",
    isEnabled: true,
  },
  symbol: "AAPL",
  quote: {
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
  },
  bars: [
    { time: 1_717_000_000, open: 198, high: 202, low: 197, close: 200, volume: 1_000_000 },
  ],
  news: [
    {
      uuid: "news-1",
      title: "Apple reports product update",
      publisher: "Example News",
      link: "https://example.com/news",
      publishedAt: "2026-08-31T12:00:00.000Z",
    },
  ],
  planner: {
    direction: "long",
    entryPrice: 200,
    targetProfitPercent: 10,
    maxLossPercent: 5,
    targetPrice: 220,
    stopLossPrice: 190,
    riskRewardRatio: 2,
  },
};

describe("generateStockAnalysis", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubGlobal("fetch", vi.fn());
  });

  it("requests strict JSON analysis from OpenAI and validates the response", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(validAnalysis) } }],
      }), { status: 200 }),
    );

    const analysis = await generateStockAnalysis(baseInput);

    expect(analysis).toEqual(validAnalysis);
    expect(fetch).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sk-test12345678901234567890",
        },
      }),
    );

    const requestBody = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(requestBody.model).toBe("gpt-4o-mini");
    expect(requestBody.max_tokens).toBe(4096);
    expect(requestBody.response_format.type).toBe("json_schema");
    expect(requestBody.messages[1].content).not.toContain("sk-test");
  });

  it("uses max_completion_tokens for GPT-5-style models", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(validAnalysis) } }],
      }), { status: 200 }),
    );

    await generateStockAnalysis({
      ...baseInput,
      credential: {
        ...baseInput.credential!,
        model: "cx/gpt-5.5",
      },
    });

    const requestBody = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(requestBody.max_completion_tokens).toBe(4096);
    expect(requestBody.max_tokens).toBeUndefined();
  });

  it("uses a bounded token budget from AI_ANALYSIS_MAX_OUTPUT_TOKENS", async () => {
    vi.stubEnv("AI_ANALYSIS_MAX_OUTPUT_TOKENS", "8192");
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(validAnalysis) } }],
      }), { status: 200 }),
    );

    await generateStockAnalysis(baseInput);

    const requestBody = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(requestBody.max_tokens).toBe(8192);
  });

  it("falls back when strict JSON schema response format is rejected", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "unsupported response_format" } }), { status: 400 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(validAnalysis) } }],
        }), { status: 200 }),
      );

    const analysis = await generateStockAnalysis(baseInput);

    expect(analysis).toEqual(validAnalysis);
    expect(fetch).toHaveBeenCalledTimes(2);
    const firstRequestBody = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    const secondRequestBody = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(firstRequestBody.response_format.type).toBe("json_schema");
    expect(secondRequestBody.response_format.type).toBe("json_object");
  });

  it("falls back to prompt-only JSON when json_object response format is also rejected", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "unsupported json_schema" } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "unsupported json_object" } }), { status: 400 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(validAnalysis) } }],
        }), { status: 200 }),
      );

    const analysis = await generateStockAnalysis(baseInput);

    expect(analysis).toEqual(validAnalysis);
    expect(fetch).toHaveBeenCalledTimes(3);
    const finalRequestBody = JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body));
    expect(finalRequestBody.response_format).toBeUndefined();
  });

  it("accepts JSON wrapped in a markdown code fence", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(validAnalysis)}\n\`\`\`` } }],
      }), { status: 200 }),
    );

    const analysis = await generateStockAnalysis(baseInput);

    expect(analysis).toEqual(validAnalysis);
  });

  it("throws a provider error with sanitized provider details when OpenAI rejects the request", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      error: { message: "insufficient max_completion_tokens" },
    }), { status: 500 }));

    await expect(generateStockAnalysis(baseInput)).rejects.toMatchObject({
      code: "provider_error",
      message: "OpenAI analysis request failed with status 500: insufficient max_completion_tokens",
    });
  });

  it("throws a parse error when OpenAI returns malformed JSON content", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: "not json" } }],
      }), { status: 200 }),
    );

    await expect(generateStockAnalysis(baseInput)).rejects.toMatchObject({
      code: "parse_error",
    });
  });

  it("throws a parse error when OpenAI JSON does not match the analysis schema", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ ...validAnalysis, recommendation: "aggressively bullish" }) } }],
      }), { status: 200 }),
    );

    await expect(generateStockAnalysis(baseInput)).rejects.toMatchObject({
      code: "parse_error",
    });
  });

  it("throws when AI analysis is globally disabled", async () => {
    vi.stubEnv("AI_ANALYSIS_ENABLED", "false");

    await expect(generateStockAnalysis(baseInput)).rejects.toMatchObject({
      code: "disabled",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("throws when no credential is provided", async () => {
    await expect(generateStockAnalysis({
      ...baseInput,
      credential: null,
    })).rejects.toBeInstanceOf(AiAnalysisError);
    await expect(generateStockAnalysis({
      ...baseInput,
      credential: null,
    })).rejects.toMatchObject({ code: "missing_credential" });
  });
});
