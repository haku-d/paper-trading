import { z } from "zod";

const EvidenceReasonCodeSchema = z.enum([
  "NOT_FOUND",
  "STALE",
  "PROVIDER_ERROR",
  "MALFORMED",
]);
const sourceSchema = z.string().trim().min(1).max(100);
const asOfSchema = z.string().datetime({ offset: true });

const NewsAvailableSchema = z.object({
  status: z.literal("AVAILABLE"),
  source: sourceSchema,
  asOf: asOfSchema,
  catalystPresent: z.boolean(),
  headlineCount: z.number().int().nonnegative(),
}).strict().superRefine((value, context) => {
  if (value.catalystPresent && value.headlineCount === 0) {
    context.addIssue({ code: "custom", path: ["headlineCount"], message: "A catalyst requires at least one headline" });
  }
});

const NewsUnavailableSchema = z.object({
  status: z.literal("UNAVAILABLE"),
  source: sourceSchema.optional(),
  reasonCode: EvidenceReasonCodeSchema,
}).strict();

const NewsErrorSchema = z.object({
  status: z.literal("ERROR"),
  source: sourceSchema.optional(),
  reasonCode: EvidenceReasonCodeSchema,
}).strict();

export const MomentumNewsEvidenceSchema = z.union([
  NewsAvailableSchema,
  NewsUnavailableSchema,
  NewsErrorSchema,
]);

const FloatAvailableSchema = z.object({
  status: z.literal("AVAILABLE"),
  source: sourceSchema,
  asOf: asOfSchema,
  floatShares: z.number().finite().positive(),
}).strict();

const FloatUnavailableSchema = z.object({
  status: z.literal("UNAVAILABLE"),
  source: sourceSchema.optional(),
  reasonCode: EvidenceReasonCodeSchema,
}).strict();

const FloatErrorSchema = z.object({
  status: z.literal("ERROR"),
  source: sourceSchema.optional(),
  reasonCode: EvidenceReasonCodeSchema,
}).strict();

export const MomentumFloatEvidenceSchema = z.discriminatedUnion("status", [
  FloatAvailableSchema,
  FloatUnavailableSchema,
  FloatErrorSchema,
]);

export type MomentumNewsEvidence = z.infer<typeof MomentumNewsEvidenceSchema>;
export type MomentumFloatEvidence = z.infer<typeof MomentumFloatEvidenceSchema>;

export type MomentumProviderEvidenceInput = {
  news: unknown;
  primaryFloat: unknown;
  secondaryFloat: unknown;
  maxNewsAgeMs: number;
  maxFloatAgeMs: number;
  floatDisagreementTolerance?: number;
};

export type MomentumEvidenceReason =
  | "NEWS_EVIDENCE_INVALID"
  | "NEWS_UNAVAILABLE"
  | "NEWS_ERROR"
  | "NEWS_TIMESTAMP_INVALID"
  | "NEWS_STALE"
  | "FLOAT_EVIDENCE_INVALID"
  | "FLOAT_UNAVAILABLE"
  | "FLOAT_ERROR"
  | "FLOAT_TIMESTAMP_INVALID"
  | "FLOAT_STALE"
  | "FLOAT_SOURCES_NOT_INDEPENDENT"
  | "FLOAT_SOURCES_DISAGREE";

export type MomentumEvidenceDecision = {
  lane: "MAIN" | "TEST" | "BLOCKED";
  reasonCode: MomentumEvidenceReason | null;
  catalystPresent: boolean | null;
  floatShares: number | null;
  floatDisagreementRatio: number | null;
  newsSource: string | null;
  newsAsOf: string | null;
  primaryFloatSource: string | null;
  primaryFloatAsOf: string | null;
  secondaryFloatSource: string | null;
  secondaryFloatAsOf: string | null;
};

function blocked(reasonCode: MomentumEvidenceReason): MomentumEvidenceDecision {
  return {
    lane: "BLOCKED",
    reasonCode,
    catalystPresent: null,
    floatShares: null,
    floatDisagreementRatio: null,
    newsSource: null,
    newsAsOf: null,
    primaryFloatSource: null,
    primaryFloatAsOf: null,
    secondaryFloatSource: null,
    secondaryFloatAsOf: null,
  };
}

function freshEvidenceStatus(asOf: string, now: Date, maxAgeMs: number): "FRESH" | "STALE" | "INVALID" {
  const timestamp = Date.parse(asOf);
  if (!Number.isFinite(timestamp) || !Number.isFinite(now.getTime()) || timestamp > now.getTime()) return "INVALID";
  if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) return "INVALID";
  return now.getTime() - timestamp <= maxAgeMs ? "FRESH" : "STALE";
}

export function evaluateMomentumEvidence(input: MomentumProviderEvidenceInput & { now: Date }): MomentumEvidenceDecision {
  if (input.news == null) return blocked("NEWS_UNAVAILABLE");
  if (input.primaryFloat == null || input.secondaryFloat == null) return blocked("FLOAT_UNAVAILABLE");

  const newsResult = MomentumNewsEvidenceSchema.safeParse(input.news);
  if (!newsResult.success) return blocked("NEWS_EVIDENCE_INVALID");
  const news = newsResult.data;
  if (news.status === "UNAVAILABLE") return blocked("NEWS_UNAVAILABLE");
  if (news.status === "ERROR") return blocked("NEWS_ERROR");
  const newsFreshness = freshEvidenceStatus(news.asOf, input.now, input.maxNewsAgeMs);
  if (newsFreshness === "INVALID") return blocked("NEWS_TIMESTAMP_INVALID");
  if (newsFreshness === "STALE") return blocked("NEWS_STALE");

  const primaryResult = MomentumFloatEvidenceSchema.safeParse(input.primaryFloat);
  const secondaryResult = MomentumFloatEvidenceSchema.safeParse(input.secondaryFloat);
  if (!primaryResult.success || !secondaryResult.success) return blocked("FLOAT_EVIDENCE_INVALID");
  const primary = primaryResult.data;
  const secondary = secondaryResult.data;
  if (primary.status === "UNAVAILABLE" || secondary.status === "UNAVAILABLE") return blocked("FLOAT_UNAVAILABLE");
  if (primary.status === "ERROR" || secondary.status === "ERROR") return blocked("FLOAT_ERROR");

  const primaryFreshness = freshEvidenceStatus(primary.asOf, input.now, input.maxFloatAgeMs);
  const secondaryFreshness = freshEvidenceStatus(secondary.asOf, input.now, input.maxFloatAgeMs);
  if (primaryFreshness === "INVALID" || secondaryFreshness === "INVALID") return blocked("FLOAT_TIMESTAMP_INVALID");
  if (primaryFreshness === "STALE" || secondaryFreshness === "STALE") return blocked("FLOAT_STALE");
  if (primary.source.toLocaleLowerCase() === secondary.source.toLocaleLowerCase()) {
    return blocked("FLOAT_SOURCES_NOT_INDEPENDENT");
  }

  const floatDisagreementRatio = Math.abs(primary.floatShares - secondary.floatShares)
    / (primary.floatShares / 2 + secondary.floatShares / 2);
  const tolerance = input.floatDisagreementTolerance ?? 0.25;
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1 || floatDisagreementRatio - tolerance > 1e-12) {
    return blocked("FLOAT_SOURCES_DISAGREE");
  }

  return {
    lane: news.catalystPresent ? "MAIN" : "TEST",
    reasonCode: null,
    catalystPresent: news.catalystPresent,
    floatShares: primary.floatShares,
    floatDisagreementRatio,
    newsSource: news.source,
    newsAsOf: news.asOf,
    primaryFloatSource: primary.source,
    primaryFloatAsOf: primary.asOf,
    secondaryFloatSource: secondary.source,
    secondaryFloatAsOf: secondary.asOf,
  };
}
