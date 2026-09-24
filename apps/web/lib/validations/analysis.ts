import { z } from "zod";
import { SymbolSchema } from "./common";

export const AnalysisRangeSchema = z.enum([
  "1d",
  "5d",
  "1mo",
  "3mo",
  "ytd",
]);

export const AnalysisIntervalSchema = z.enum([
  "1m",
  "2m",
  "5m",
  "15m",
  "30m",
  "60m",
  "90m",
  "1h",
  "1d",
  "5d",
  "1wk",
  "1mo",
  "3mo",
]);

export const EntryPlannerDirectionSchema = z.enum(["long", "short"]);

const PositiveFiniteNumberSchema = (field: string) =>
  z
    .number({ invalid_type_error: `${field} must be a number` })
    .finite(`${field} must be finite`)
    .positive(`${field} must be positive`);

export const EntryPlannerCalculationSchema = z.object({
  direction: EntryPlannerDirectionSchema.default("long"),
  entryPrice: PositiveFiniteNumberSchema("entryPrice"),
  targetProfitPercent: PositiveFiniteNumberSchema("targetProfitPercent"),
  maxLossPercent: PositiveFiniteNumberSchema("maxLossPercent"),
});

export const EntryPlannerSchema = EntryPlannerCalculationSchema.extend({
  targetPrice: PositiveFiniteNumberSchema("targetPrice"),
  stopLossPrice: PositiveFiniteNumberSchema("stopLossPrice"),
  riskRewardRatio: PositiveFiniteNumberSchema("riskRewardRatio").nullable(),
}).superRefine((planner, ctx) => {
  if (planner.direction === "long") {
    if (planner.stopLossPrice >= planner.entryPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stopLossPrice"],
        message: "stopLossPrice must be below entryPrice for long plans",
      });
    }

    if (planner.targetPrice <= planner.entryPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetPrice"],
        message: "targetPrice must be above entryPrice for long plans",
      });
    }
  }

  if (planner.direction === "short") {
    if (planner.stopLossPrice <= planner.entryPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stopLossPrice"],
        message: "stopLossPrice must be above entryPrice for short plans",
      });
    }

    if (planner.targetPrice >= planner.entryPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetPrice"],
        message: "targetPrice must be below entryPrice for short plans",
      });
    }
  }
});

export const AnalyzeStockRequestSchema = z
  .object({
    symbol: SymbolSchema,
    range: AnalysisRangeSchema.default("1mo"),
    interval: AnalysisIntervalSchema.default("5m"),
    planner: EntryPlannerSchema.optional(),
  })
  .strict();

export const AnalyzeStocksBatchRequestSchema = z
  .object({
    symbols: z.array(SymbolSchema).min(1, "At least one symbol is required").max(100, "At most 100 symbols can be analyzed at once"),
    range: AnalysisRangeSchema.default("1mo"),
    interval: AnalysisIntervalSchema.default("5m"),
  })
  .strict()
  .transform((input) => ({
    ...input,
    symbols: Array.from(new Set(input.symbols)),
  }));

export const AskStockQuestionRequestSchema = z
  .object({
    symbol: SymbolSchema,
    question: z.string().trim().min(3, "Question is too short").max(1_000, "Question is too long"),
    range: AnalysisRangeSchema.default("1mo"),
    interval: AnalysisIntervalSchema.default("5m"),
  })
  .strict();

export const AiChatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(4_000),
});

export const ChatStockQuestionRequestSchema = z
  .object({
    symbol: SymbolSchema,
    messages: z.array(AiChatMessageSchema).min(1).max(12),
    range: AnalysisRangeSchema.default("1mo"),
    interval: AnalysisIntervalSchema.default("5m"),
  })
  .strict();

export const SymbolNewsRequestSchema = z
  .object({
    symbol: SymbolSchema,
    companyName: z.string().trim().min(1).max(200).optional(),
    sectors: z.array(z.string().trim().min(1).max(80)).max(5).optional(),
    maxResults: z.number().int().min(1).max(10).default(5),
  })
  .strict();

export const AnalysisRecommendationSchema = z.enum([
  "bullish",
  "bearish",
  "neutral",
  "watch",
]);

export const AnalysisConfidenceSchema = z.enum(["low", "medium", "high"]);

const AnalysisTextSchema = (field: string) =>
  z.string().trim().min(1, `${field} is required`).max(4_000, `${field} is too long`);

function normalizeTextList(value: unknown): unknown {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];

    const lines = trimmed
      .split(/\n+/)
      .map((line) => line.replace(/^\s*[-*•\d.)]+\s*/, "").trim())
      .filter(Boolean);

    return lines.length > 1 ? lines : [trimmed];
  }

  return value;
}

const AnalysisTextListSchema = (field: string) =>
  z.preprocess(
    normalizeTextList,
    z.array(AnalysisTextSchema(field)).max(12, `${field} has too many items`),
  );

function normalizeDateTime(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : value;
}

function normalizeRecommendation(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const normalized = value.trim().toLowerCase();
  if (["buy", "long", "positive"].includes(normalized)) return "bullish";
  if (["sell", "short", "negative"].includes(normalized)) return "bearish";
  if (["hold", "sideways", "mixed"].includes(normalized)) return "neutral";
  if (["wait", "monitor"].includes(normalized)) return "watch";

  return normalized;
}

function normalizeConfidence(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const normalized = value.trim().toLowerCase();
  if (["modest", "moderate"].includes(normalized)) return "medium";

  return normalized;
}

function normalizePriceLevel(value: unknown): unknown {
  if (typeof value === "number") return value;

  if (typeof value === "string") {
    const match = value.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : value;
  }

  if (value && typeof value === "object" && "price" in value) {
    return normalizePriceLevel((value as { price: unknown }).price);
  }

  return value;
}

const AnalysisDateTimeStringSchema = z.preprocess(
  normalizeDateTime,
  z.string().datetime({ message: "generatedAt must be an ISO datetime" }),
);

const AnalysisResponseRecommendationSchema = z.preprocess(
  normalizeRecommendation,
  AnalysisRecommendationSchema,
);

const AnalysisResponseConfidenceSchema = z.preprocess(
  normalizeConfidence,
  AnalysisConfidenceSchema,
);

const PriceLevelSchema = z.preprocess(
  normalizePriceLevel,
  PositiveFiniteNumberSchema("price level"),
);

export const AnalyzeStockResponseSchema = z.object({
  symbol: SymbolSchema,
  generatedAt: AnalysisDateTimeStringSchema,
  recommendation: AnalysisResponseRecommendationSchema,
  confidence: AnalysisResponseConfidenceSchema,
  summary: AnalysisTextSchema("summary"),
  technicalSetup: AnalysisTextListSchema("technicalSetup"),
  newsSummary: AnalysisTextListSchema("newsSummary"),
  keyLevels: z.object({
    support: z.array(PriceLevelSchema).max(10).default([]),
    resistance: z.array(PriceLevelSchema).max(10).default([]),
  }).default({ support: [], resistance: [] }),
  entryConsiderations: AnalysisTextListSchema("entryConsiderations"),
  riskManagement: AnalysisTextListSchema("riskManagement"),
  warnings: AnalysisTextListSchema("warnings"),
  disclaimer: AnalysisTextSchema("disclaimer"),
});

export const AnalyzeStockSuccessSchema = z
  .object({
    analysis: AnalyzeStockResponseSchema,
    dataContext: z.object({
      symbol: SymbolSchema,
      mandateData: z.object({
        range: AnalysisRangeSchema,
        interval: AnalysisIntervalSchema,
        barsUsed: z.number().int().min(0),
        purpose: z.literal("mandate_eligibility"),
      }),
      decisionData: z.object({
        interval: AnalysisIntervalSchema,
        purpose: z.literal("scanner_setup_and_trade_decision"),
        barsUsed: z.number().int().min(0),
        latestBarAt: z.string().datetime().nullable(),
      }),
      quote: z.object({
        updatedAt: z.string().datetime().optional(),
      }),
      newsUsed: z.number().int().min(0),
    }),
  })
  .strict();

export type AnalysisRange = z.infer<typeof AnalysisRangeSchema>;
export type AnalysisInterval = z.infer<typeof AnalysisIntervalSchema>;
export type EntryPlannerDirection = z.infer<typeof EntryPlannerDirectionSchema>;
export type EntryPlannerCalculationInput = z.infer<typeof EntryPlannerCalculationSchema>;
export type EntryPlannerInput = z.infer<typeof EntryPlannerSchema>;
export type AnalysisRecommendation = z.infer<typeof AnalysisRecommendationSchema>;
export type AnalysisConfidence = z.infer<typeof AnalysisConfidenceSchema>;
export type AnalyzeStockRequest = z.infer<typeof AnalyzeStockRequestSchema>;
export type AnalyzeStocksBatchRequest = z.infer<typeof AnalyzeStocksBatchRequestSchema>;
export type AskStockQuestionRequest = z.infer<typeof AskStockQuestionRequestSchema>;
export type ChatStockQuestionRequest = z.infer<typeof ChatStockQuestionRequestSchema>;
export type AnalyzeStockResponse = z.infer<typeof AnalyzeStockResponseSchema>;
export type AnalyzeStockSuccess = z.infer<typeof AnalyzeStockSuccessSchema>;
