import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import {
  DEFAULT_FORWARD_HORIZONS_BARS,
  type ForwardPerformanceBar,
} from "./forward-performance";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");
const positiveInt = z.number().int().positive();

export const ShadowForwardDecisionSchema = z.object({
  id: z.string().min(1),
  symbol: z.string().min(1),
  barTime: z.string().datetime(),
  generatedAt: z.string().datetime(),
  profileVersionId: z.string().min(1).nullable().optional(),
  strategyVersion: z.string().min(1),
  qualityPassed: z.boolean(),
  recommendation: z.string().min(1),
  score: z.number().int().nullable().optional(),
}).strict();

export type ShadowForwardDecision = z.infer<typeof ShadowForwardDecisionSchema>;

export const ShadowForwardOutcomeRowSchema = z.object({
  decisionId: z.string().min(1),
  symbol: z.string().min(1),
  barTime: z.string().datetime(),
  generatedAt: z.string().datetime(),
  profileVersionId: z.string().min(1).nullable(),
  strategyVersion: z.string().min(1),
  qualityPassed: z.boolean(),
  recommendation: z.string().min(1),
  score: z.number().int().nullable(),
  horizonBars: positiveInt,
  status: z.enum(["READY", "INSUFFICIENT_BARS", "NO_ENTRY_BAR", "INVALID_ENTRY_PRICE"]),
  entryBarTime: z.string().datetime().nullable(),
  horizonBarTime: z.string().datetime().nullable(),
  entryPrice: decimalString.nullable(),
  horizonClose: decimalString.nullable(),
  returnPct: decimalString.nullable(),
  mae: decimalString.nullable(),
  mfe: decimalString.nullable(),
}).strict();

export type ShadowForwardOutcomeRow = z.infer<typeof ShadowForwardOutcomeRowSchema>;

export const ShadowForwardSummaryRowSchema = z.object({
  horizonBars: positiveInt,
  evaluatedDecisions: z.number().int().nonnegative(),
  avgReturnPct: decimalString,
  winRate: decimalString,
  avgMae: decimalString,
  avgMfe: decimalString,
}).strict();

export type ShadowForwardSummaryRow = z.infer<typeof ShadowForwardSummaryRowSchema>;

export const ShadowForwardEvidenceSchema = z.object({
  decisionsCount: z.number().int().nonnegative(),
  readyRowsCount: z.number().int().nonnegative(),
  horizons: z.array(positiveInt),
  rows: z.array(ShadowForwardOutcomeRowSchema),
  summary: z.array(ShadowForwardSummaryRowSchema),
}).strict();

export type ShadowForwardEvidence = z.infer<typeof ShadowForwardEvidenceSchema>;

export interface EvaluateShadowForwardEvidenceInput {
  decisions: ReadonlyArray<ShadowForwardDecision>;
  barsBySymbol: Readonly<Record<string, ReadonlyArray<ForwardPerformanceBar>>>;
  horizons?: ReadonlyArray<number>;
}

function decimal(value: number | string): Decimal {
  return new Decimal(value);
}

function fixed(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function isoFromSeconds(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function normalizeHorizons(horizons?: ReadonlyArray<number>): number[] {
  return [...new Set((horizons ?? DEFAULT_FORWARD_HORIZONS_BARS).filter((h) => Number.isInteger(h) && h > 0))]
    .sort((a, b) => a - b);
}

function findEntryBarIndex(bars: ReadonlyArray<ForwardPerformanceBar>, decisionBarTimeIso: string): number {
  const decisionSeconds = Math.floor(new Date(decisionBarTimeIso).getTime() / 1000);
  return bars.findIndex((bar) => bar.time > decisionSeconds);
}

function emptyOutcome(args: {
  decision: ShadowForwardDecision;
  horizonBars: number;
  status: ShadowForwardOutcomeRow["status"];
  entryBar?: ForwardPerformanceBar;
}): ShadowForwardOutcomeRow {
  return ShadowForwardOutcomeRowSchema.parse({
    decisionId: args.decision.id,
    symbol: args.decision.symbol,
    barTime: args.decision.barTime,
    generatedAt: args.decision.generatedAt,
    profileVersionId: args.decision.profileVersionId ?? null,
    strategyVersion: args.decision.strategyVersion,
    qualityPassed: args.decision.qualityPassed,
    recommendation: args.decision.recommendation,
    score: args.decision.score ?? null,
    horizonBars: args.horizonBars,
    status: args.status,
    entryBarTime: args.entryBar ? isoFromSeconds(args.entryBar.time) : null,
    horizonBarTime: null,
    entryPrice: args.entryBar ? fixed(decimal(args.entryBar.close)) : null,
    horizonClose: null,
    returnPct: null,
    mae: null,
    mfe: null,
  });
}

function readyOutcome(args: {
  decision: ShadowForwardDecision;
  horizonBars: number;
  entryBar: ForwardPerformanceBar;
  horizonBar: ForwardPerformanceBar;
  barsBetweenEntryAndHorizon: ReadonlyArray<ForwardPerformanceBar>;
}): ShadowForwardOutcomeRow {
  const entryPrice = decimal(args.entryBar.close);
  const horizonClose = decimal(args.horizonBar.close);
  const returnPct = horizonClose.sub(entryPrice).div(entryPrice).mul(100);
  const minLow = Decimal.min(...args.barsBetweenEntryAndHorizon.map((bar) => decimal(bar.low)));
  const maxHigh = Decimal.max(...args.barsBetweenEntryAndHorizon.map((bar) => decimal(bar.high)));

  return ShadowForwardOutcomeRowSchema.parse({
    decisionId: args.decision.id,
    symbol: args.decision.symbol,
    barTime: args.decision.barTime,
    generatedAt: args.decision.generatedAt,
    profileVersionId: args.decision.profileVersionId ?? null,
    strategyVersion: args.decision.strategyVersion,
    qualityPassed: args.decision.qualityPassed,
    recommendation: args.decision.recommendation,
    score: args.decision.score ?? null,
    horizonBars: args.horizonBars,
    status: "READY",
    entryBarTime: isoFromSeconds(args.entryBar.time),
    horizonBarTime: isoFromSeconds(args.horizonBar.time),
    entryPrice: fixed(entryPrice),
    horizonClose: fixed(horizonClose),
    returnPct: fixed(returnPct),
    mae: fixed(minLow.sub(entryPrice)),
    mfe: fixed(maxHigh.sub(entryPrice)),
  });
}

function summarize(rows: ReadonlyArray<ShadowForwardOutcomeRow>, horizons: ReadonlyArray<number>): ShadowForwardSummaryRow[] {
  return horizons.map((horizonBars) => {
    const readyRows = rows.filter((row) => row.horizonBars === horizonBars && row.status === "READY");
    if (readyRows.length === 0) {
      return ShadowForwardSummaryRowSchema.parse({
        horizonBars,
        evaluatedDecisions: 0,
        avgReturnPct: "0.0000",
        winRate: "0.0000",
        avgMae: "0.0000",
        avgMfe: "0.0000",
      });
    }

    const count = decimal(readyRows.length);
    const sumReturn = readyRows.reduce((sum, row) => sum.plus(row.returnPct ?? "0"), decimal(0));
    const wins = readyRows.filter((row) => decimal(row.returnPct ?? "0").gt(0)).length;
    const sumMae = readyRows.reduce((sum, row) => sum.plus(row.mae ?? "0"), decimal(0));
    const sumMfe = readyRows.reduce((sum, row) => sum.plus(row.mfe ?? "0"), decimal(0));

    return ShadowForwardSummaryRowSchema.parse({
      horizonBars,
      evaluatedDecisions: readyRows.length,
      avgReturnPct: fixed(sumReturn.div(count)),
      winRate: fixed(decimal(wins).div(count)),
      avgMae: fixed(sumMae.div(count)),
      avgMfe: fixed(sumMfe.div(count)),
    });
  });
}

/**
 * Evaluate recorded shadow decisions against bars that arrived after the decision.
 *
 * The decision bar is never used as the entry. The first bar strictly after the
 * decision bar is the hypothetical entry bar, which matches live behavior where
 * the rule engine can only act after a completed decision bar is known.
 */
export function evaluateShadowForwardEvidence(input: EvaluateShadowForwardEvidenceInput): ShadowForwardEvidence {
  const horizons = normalizeHorizons(input.horizons);
  const rows: ShadowForwardOutcomeRow[] = [];

  for (const rawDecision of input.decisions) {
    const decision = ShadowForwardDecisionSchema.parse(rawDecision);
    const bars = [...(input.barsBySymbol[decision.symbol] ?? [])].sort((a, b) => a.time - b.time);
    const entryIndex = findEntryBarIndex(bars, decision.barTime);

    for (const horizonBars of horizons) {
      if (entryIndex === -1) {
        rows.push(emptyOutcome({ decision, horizonBars, status: "NO_ENTRY_BAR" }));
        continue;
      }

      const entryBar = bars[entryIndex];
      if (entryBar.close <= 0 || !Number.isFinite(entryBar.close)) {
        rows.push(emptyOutcome({ decision, horizonBars, status: "INVALID_ENTRY_PRICE", entryBar }));
        continue;
      }

      const horizonIndex = entryIndex + horizonBars;
      if (horizonIndex >= bars.length) {
        rows.push(emptyOutcome({ decision, horizonBars, status: "INSUFFICIENT_BARS", entryBar }));
        continue;
      }

      rows.push(readyOutcome({
        decision,
        horizonBars,
        entryBar,
        horizonBar: bars[horizonIndex],
        barsBetweenEntryAndHorizon: bars.slice(entryIndex, horizonIndex + 1),
      }));
    }
  }

  return ShadowForwardEvidenceSchema.parse({
    decisionsCount: input.decisions.length,
    readyRowsCount: rows.filter((row) => row.status === "READY").length,
    horizons,
    rows,
    summary: summarize(rows, horizons),
  });
}
