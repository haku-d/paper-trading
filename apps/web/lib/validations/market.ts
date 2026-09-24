import { z } from "zod";

export const ScreenerScreenSchema = z.enum(["most_active"]);
export const ScreenerRegionSchema = z.enum(["CA"]);
export const ScreenerModeSchema = z.enum(["raw", "profile_activity"]);

const DEFAULT_SCREENER_LIMIT = 25;
const MAX_SCREENER_LIMIT = 100;

function normalizeLimit(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return DEFAULT_SCREENER_LIMIT;
  if (typeof value === "string") return Number(value);
  return value;
}

export const ScreenerQuerySchema = z
  .object({
    screen: ScreenerScreenSchema.default("most_active"),
    region: ScreenerRegionSchema.default("CA"),
    limit: z.preprocess(
      normalizeLimit,
      z
        .number({ invalid_type_error: "limit must be a number" })
        .int("limit must be an integer")
        .min(1, "limit must be at least 1")
        .max(MAX_SCREENER_LIMIT, `limit must be at most ${MAX_SCREENER_LIMIT}`)
        .default(DEFAULT_SCREENER_LIMIT),
    ),
    mode: ScreenerModeSchema.default("raw"),
  })
  .strict();

export type ScreenerScreen = z.infer<typeof ScreenerScreenSchema>;
export type ScreenerRegion = z.infer<typeof ScreenerRegionSchema>;
export type ScreenerMode = z.infer<typeof ScreenerModeSchema>;
export type ScreenerQuery = z.infer<typeof ScreenerQuerySchema>;
