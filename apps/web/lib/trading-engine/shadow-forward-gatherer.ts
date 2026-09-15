import { prisma } from "@/lib/db";
import type { Bar } from "@/lib/market-data/types";
import {
  evaluateShadowForwardEvidence,
  type ShadowForwardDecision,
  type ShadowForwardEvidence,
} from "./shadow-forward-evidence";

interface TradingEngineAnalysisRow {
  id: string;
  symbol: string;
  strategyVersion: string;
  barTime: Date;
  generatedAt: Date;
  recommendation: string;
  qualityPassed: boolean;
  score: number | null;
  inputSummary: unknown;
}

interface TradingEngineAnalysisReader {
  findMany(args: unknown): Promise<TradingEngineAnalysisRow[]>;
}

interface ShadowForwardPrisma {
  tradingEngineAnalysis: TradingEngineAnalysisReader;
}

export interface ShadowForwardMarketDataService {
  getBars(symbol: string, interval: string, range: string): Promise<{ bars: Bar[]; meta?: unknown }>;
}

export interface GatherShadowForwardEvidenceInput {
  userId: string;
  accountId?: string | null;
  strategyVersion: string;
  profileVersionId?: string;
  symbols?: string[];
  from?: string;
  to?: string;
  interval?: string;
  range?: string;
  quality?: "passed" | "all";
  horizons?: number[];
}

export interface GatherShadowForwardEvidenceDeps {
  marketDataService: ShadowForwardMarketDataService;
  prisma?: ShadowForwardPrisma;
}

function db(deps: GatherShadowForwardEvidenceDeps): ShadowForwardPrisma {
  return deps.prisma ?? (prisma as unknown as ShadowForwardPrisma);
}

function rangeForInterval(interval: string): string {
  if (interval === "1m") return "5d";
  if (["5m", "15m", "30m"].includes(interval)) return "60d";
  if (interval === "1h") return "730d";
  return "60d";
}

function parseDateBoundary(date: string | undefined, endOfDay: boolean): Date | undefined {
  if (!date) return undefined;
  const suffix = endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z";
  const parsed = new Date(`${date}${suffix}`);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid date: ${date}`);
  return parsed;
}

function profileVersionIdFromInputSummary(inputSummary: unknown): string | null {
  if (typeof inputSummary !== "object" || inputSummary === null) return null;
  const tradingProfile = (inputSummary as { tradingProfile?: unknown }).tradingProfile;
  if (typeof tradingProfile !== "object" || tradingProfile === null) return null;
  const value = (tradingProfile as { profileVersionId?: unknown }).profileVersionId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function toDecision(row: TradingEngineAnalysisRow): ShadowForwardDecision {
  return {
    id: row.id,
    symbol: row.symbol,
    barTime: row.barTime.toISOString(),
    generatedAt: row.generatedAt.toISOString(),
    profileVersionId: profileVersionIdFromInputSummary(row.inputSummary),
    strategyVersion: row.strategyVersion,
    qualityPassed: row.qualityPassed,
    recommendation: row.recommendation,
    score: row.score,
  };
}

function uniqueSymbols(rows: ReadonlyArray<TradingEngineAnalysisRow>, requestedSymbols?: string[]): string[] {
  const allowed = requestedSymbols ? new Set(requestedSymbols.map((symbol) => symbol.toUpperCase())) : null;
  return [...new Set(
    rows
      .map((row) => row.symbol.toUpperCase())
      .filter((symbol) => !allowed || allowed.has(symbol)),
  )].sort();
}

function buildWhere(input: GatherShadowForwardEvidenceInput): Record<string, unknown> {
  const barTime: Record<string, Date> = {};
  const from = parseDateBoundary(input.from, false);
  const to = parseDateBoundary(input.to, true);
  if (from) barTime.gte = from;
  if (to) barTime.lte = to;

  return {
    userId: input.userId,
    strategyVersion: input.strategyVersion,
    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
    ...(input.quality === "all" ? {} : { qualityPassed: true }),
    ...(input.symbols && input.symbols.length > 0 ? { symbol: { in: input.symbols.map((symbol) => symbol.toUpperCase()) } } : {}),
    ...(Object.keys(barTime).length > 0 ? { barTime } : {}),
  };
}

export async function gatherShadowForwardEvidence(
  input: GatherShadowForwardEvidenceInput,
  deps: GatherShadowForwardEvidenceDeps,
): Promise<ShadowForwardEvidence> {
  const interval = input.interval ?? "5m";
  const range = input.range ?? rangeForInterval(interval);
  const rows = await db(deps).tradingEngineAnalysis.findMany({
    where: buildWhere(input),
    orderBy: [{ barTime: "asc" }, { symbol: "asc" }],
  });

  const filteredRows = input.profileVersionId
    ? rows.filter((row) => profileVersionIdFromInputSummary(row.inputSummary) === input.profileVersionId)
    : rows;

  const symbols = uniqueSymbols(filteredRows, input.symbols);
  const barsBySymbol: Record<string, Bar[]> = {};
  await Promise.all(symbols.map(async (symbol) => {
    const result = await deps.marketDataService.getBars(symbol, interval, range);
    barsBySymbol[symbol] = [...result.bars].sort((a, b) => a.time - b.time);
  }));

  return evaluateShadowForwardEvidence({
    decisions: filteredRows.map(toDecision),
    barsBySymbol,
    horizons: input.horizons,
  });
}

export const __testing = {
  profileVersionIdFromInputSummary,
  rangeForInterval,
};
