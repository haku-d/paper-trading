import { z } from "zod";

export const ScreenerScreenSchema = z.enum(["most_active"]);
export const ScreenerRegionSchema = z.enum(["CA"]);
export const ScreenerModeSchema = z.enum(["raw", "profile_activity", "day_trading"]);

const DEFAULT_SCREENER_LIMIT = 25;
const MAX_SCREENER_LIMIT = 100;

export const DEFAULT_DAY_TRADING_SCREENER_CRITERIA = {
  minRelativeVolume: 2,
  minAverageDailyVolume: 1_000_000,
  minPrice: 2,
  maxPrice: 30,
  minAtrPercent: 2,
} as const;

function normalizeNumber(value: unknown, fallback: number): unknown {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "string") return Number(value);
  return value;
}

function normalizeLimit(value: unknown): unknown {
  return normalizeNumber(value, DEFAULT_SCREENER_LIMIT);
}

function configurableNumber(fallback: number, options: { min: number; max: number; label: string }) {
  return z.preprocess(
    (value) => normalizeNumber(value, fallback),
    z
      .number({ invalid_type_error: `${options.label} must be a number` })
      .finite(`${options.label} must be finite`)
      .min(options.min, `${options.label} must be at least ${options.min}`)
      .max(options.max, `${options.label} must be at most ${options.max}`)
      .default(fallback),
  );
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
    minRelativeVolume: configurableNumber(DEFAULT_DAY_TRADING_SCREENER_CRITERIA.minRelativeVolume, {
      min: 0,
      max: 100,
      label: "minRelativeVolume",
    }),
    minAverageDailyVolume: configurableNumber(DEFAULT_DAY_TRADING_SCREENER_CRITERIA.minAverageDailyVolume, {
      min: 0,
      max: 1_000_000_000,
      label: "minAverageDailyVolume",
    }),
    minPrice: configurableNumber(DEFAULT_DAY_TRADING_SCREENER_CRITERIA.minPrice, {
      min: 0,
      max: 1_000_000,
      label: "minPrice",
    }),
    maxPrice: configurableNumber(DEFAULT_DAY_TRADING_SCREENER_CRITERIA.maxPrice, {
      min: 0,
      max: 1_000_000,
      label: "maxPrice",
    }),
    minAtrPercent: configurableNumber(DEFAULT_DAY_TRADING_SCREENER_CRITERIA.minAtrPercent, {
      min: 0,
      max: 100,
      label: "minAtrPercent",
    }),
  })
  .strict()
  .refine((query) => query.minPrice <= query.maxPrice, {
    message: "minPrice must be less than or equal to maxPrice",
    path: ["minPrice"],
  });

export type ScreenerScreen = z.infer<typeof ScreenerScreenSchema>;
export type ScreenerRegion = z.infer<typeof ScreenerRegionSchema>;
export type ScreenerMode = z.infer<typeof ScreenerModeSchema>;
export type ScreenerQuery = z.infer<typeof ScreenerQuerySchema>;
