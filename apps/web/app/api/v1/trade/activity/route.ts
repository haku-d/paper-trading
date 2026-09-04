import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";

export const runtime = "nodejs";

type AnalysisJson = {
  summary?: unknown;
  technicalSetup?: unknown;
  entryConsiderations?: unknown;
  riskManagement?: unknown;
  warnings?: unknown;
};

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function asAnalysisJson(value: unknown): AnalysisJson {
  return typeof value === "object" && value !== null ? (value as AnalysisJson) : {};
}

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 25), 1), 100);
  const account = await resolveAccount(requestAuth, request);

  const analyses = await prisma.tradingEngineAnalysis.findMany({
    where: {
      userId: requestAuth.userId,
      ...(account ? { OR: [{ accountId: account.id }, { accountId: null }] } : {}),
    },
    orderBy: { generatedAt: "desc" },
    take: limit,
    select: {
      id: true,
      symbol: true,
      strategyVersion: true,
      barTime: true,
      generatedAt: true,
      quoteUpdatedAt: true,
      recommendation: true,
      confidence: true,
      qualityPassed: true,
      qualityReasons: true,
      score: true,
      analysis: true,
      inputSummary: true,
    },
  });

  const events = analyses.map((analysis) => {
    const analysisJson = asAnalysisJson(analysis.analysis);
    return {
      id: analysis.id,
      type: analysis.qualityPassed ? "quality_passed" : "quality_rejected",
      symbol: analysis.symbol,
      strategyVersion: analysis.strategyVersion,
      generatedAt: analysis.generatedAt.toISOString(),
      barTime: analysis.barTime.toISOString(),
      quoteUpdatedAt: analysis.quoteUpdatedAt?.toISOString() ?? null,
      recommendation: analysis.recommendation,
      confidence: analysis.confidence,
      qualityPassed: analysis.qualityPassed,
      qualityReasons: toStringArray(analysis.qualityReasons),
      score: analysis.score,
      summary: typeof analysisJson.summary === "string" ? analysisJson.summary : null,
      scannerLines: toStringArray(analysisJson.technicalSetup),
      setupLines: toStringArray(analysisJson.entryConsiderations),
      riskLines: toStringArray(analysisJson.riskManagement),
      warnings: toStringArray(analysisJson.warnings),
      inputSummary: analysis.inputSummary,
    };
  });

  return NextResponse.json({ events });
}
