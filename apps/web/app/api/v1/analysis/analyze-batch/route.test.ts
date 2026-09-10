import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

vi.mock("@/lib/trading-engine/shadow-analysis", () => ({
  runShadowAnalysisForSymbol: vi.fn(),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const rateLimitMock = rateLimit as ReturnType<typeof vi.fn>;
const runAnalysisMock = runShadowAnalysisForSymbol as ReturnType<typeof vi.fn>;

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/analysis/analyze-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeAnalysis(symbol: string) {
  return {
    analysis: {
      symbol,
      generatedAt: "2026-08-31T12:00:00.000Z",
      recommendation: "watch",
      confidence: "medium",
      summary: `${symbol} is worth monitoring.`,
      technicalSetup: [],
      newsSummary: [],
      keyLevels: { support: [], resistance: [] },
      entryConsiderations: [],
      riskManagement: [],
      warnings: [],
      disclaimer: "Educational rules-based analysis only, not financial advice.",
    },
    dataContext: {
      symbol,
      mandateData: { range: "1mo", interval: "5m", barsUsed: 100, purpose: "mandate_eligibility" },
      decisionData: {
        interval: "5m",
        purpose: "scanner_setup_and_trade_decision",
        barsUsed: 100,
        latestBarAt: "2026-08-31T12:00:00.000Z",
      },
      quote: { updatedAt: "2026-08-31T12:00:00.000Z" },
      newsUsed: 0,
    },
  };
}

describe("POST /api/v1/analysis/analyze-batch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1" });
    rateLimitMock.mockReturnValue(null);
    runAnalysisMock.mockImplementation(async ({ symbol }: { symbol: string }) => makeAnalysis(symbol));
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(jsonRequest({ symbols: ["SHOP.TO"] }));

    expect(res.status).toBe(401);
    expect(runAnalysisMock).not.toHaveBeenCalled();
  });

  it("rejects invalid batch requests", async () => {
    const res = await POST(jsonRequest({ symbols: [] }));

    expect(res.status).toBe(400);
    expect(runAnalysisMock).not.toHaveBeenCalled();
  });

  it("returns rate-limit responses before running analysis", async () => {
    rateLimitMock.mockReturnValue(new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }));

    const res = await POST(jsonRequest({ symbols: ["SHOP.TO"] }));

    expect(res.status).toBe(429);
    expect(runAnalysisMock).not.toHaveBeenCalled();
  });

  it("analyzes normalized unique symbols in one batch request", async () => {
    const res = await POST(jsonRequest({ symbols: ["shop.to", "SHOP.TO", "cnq.to"] }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(resolveAccountMock).toHaveBeenCalledOnce();
    expect(runAnalysisMock).toHaveBeenCalledTimes(2);
    expect(runAnalysisMock).toHaveBeenNthCalledWith(1, {
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      range: "1mo",
      interval: "5m",
    });
    expect(runAnalysisMock).toHaveBeenNthCalledWith(2, {
      userId: "user-1",
      accountId: "acct-1",
      symbol: "CNQ.TO",
      range: "1mo",
      interval: "5m",
    });
    expect(body.requested).toBe(2);
    expect(body.completed).toBe(2);
    expect(body.failed).toBe(0);
    expect(body.results["SHOP.TO"].analysis.symbol).toBe("SHOP.TO");
    expect(body.results["CNQ.TO"].analysis.symbol).toBe("CNQ.TO");
  });

  it("returns per-symbol errors without failing the entire batch", async () => {
    runAnalysisMock.mockImplementation(async ({ symbol }: { symbol: string }) => {
      if (symbol === "CNQ.TO") throw new Error("upstream");
      return makeAnalysis(symbol);
    });
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(jsonRequest({ symbols: ["SHOP.TO", "CNQ.TO"] }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.completed).toBe(1);
    expect(body.failed).toBe(1);
    expect(body.results["SHOP.TO"].analysis.symbol).toBe("SHOP.TO");
    expect(body.errors["CNQ.TO"]).toBe("Failed to prepare market data for analysis");
    consoleSpy.mockRestore();
  });
});
