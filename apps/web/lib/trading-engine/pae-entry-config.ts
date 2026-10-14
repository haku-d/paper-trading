import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { PaeFeeScheduleSchema } from "./pae-fees";
import { PAE_CONTROL_VERSION, type PaeControlEntryInput } from "./pae-control-contracts";
import type { PaeEntryConfig, PaeEntryPolicy, PaeEntryInput } from "./pae-entry-contracts";

const D = Decimal.clone({ precision: 128 });
const money = z.string().regex(/^[0-9]{1,18}(?:\.[0-9]{1,12})?(?![\s\S])/);
const signedMoney = z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,12})?(?![\s\S])/);
// Zod refinements can run on dirty input; pipe syntax validation before Decimal construction.
const positiveMoney = money.pipe(z.string().refine((value) => new D(value).gt(0), "Expected a positive decimal amount"));
const fraction = (maximum: string, minimum = "0") => money.pipe(z.string().refine((value) => new D(value).gte(minimum) && new D(value).lte(maximum), "Fraction outside conservative policy bounds"));
const epoch = z.number().finite().refine((value) => Number.isFinite(new Date(value * 1000).getTime()), "Invalid Unix-second timestamp");
const label = z.string().trim().min(1).max(200);

export const DEFAULT_PAE_ENTRY_POLICY: PaeEntryPolicy = Object.freeze({
  riskPerTradeFraction: "0.005", aggregateRiskFraction: "0.01", grossExposureFraction: "0.9",
  cashBufferFraction: "0.01", minNetRewardRisk: "1.5", dailyStopFraction: "0.01", drawdownStopFraction: "0.05",
  maxPositions: 2, maxShares: 1_000_000, maxSizingIterations: 10_000, stopSlippageTicks: 1,
  maxQuoteAgeSeconds: 1, maxPortfolioAgeSeconds: 30,
});

export const PaeEntryPolicySchema = z.object({
  riskPerTradeFraction: fraction("0.005"),
  aggregateRiskFraction: fraction("0.01"),
  grossExposureFraction: fraction("0.9"),
  cashBufferFraction: fraction("1", "0.01"),
  minNetRewardRisk: money.pipe(z.string().refine((value) => new D(value).gte("1.5") && new D(value).lte("100"))),
  dailyStopFraction: fraction("0.01", "0.000000000001"),
  drawdownStopFraction: fraction("0.05", "0.000000000001"),
  maxPositions: z.number().int().min(0).max(2),
  maxShares: z.number().int().min(1).max(1_000_000),
  maxSizingIterations: z.number().int().min(1).max(10_000),
  stopSlippageTicks: z.number().int().min(0).max(10_000),
  maxQuoteAgeSeconds: z.number().finite().min(0).max(1),
  maxPortfolioAgeSeconds: z.number().finite().positive().max(30),
}).strict() satisfies z.ZodType<PaeEntryPolicy>;

export const PaeEntryConfigSchema = z.object({
  fees: PaeFeeScheduleSchema,
  tickRule: z.object({
    id: label, increment: positiveMoney, minPrice: money, maxPriceExclusive: positiveMoney,
  }).strict().refine((rule) => money.safeParse(rule.minPrice).success && positiveMoney.safeParse(rule.maxPriceExclusive).success && new D(rule.minPrice).lt(rule.maxPriceExclusive), "Invalid tick-rule price band"),
  policy: PaeEntryPolicySchema.default(DEFAULT_PAE_ENTRY_POLICY),
}).strict() satisfies z.ZodType<PaeEntryConfig, z.ZodTypeDef, unknown>;

const priceNumber = z.number().finite().positive().max(1e18);
const volumeBaseline = z.object({
  status: z.enum(["AVAILABLE", "UNAVAILABLE"]),
  reason: z.enum(["CALENDAR_UNAVAILABLE", "HISTORY_SESSION_MISSING", "HISTORY_SLOT_MISSING", "DUPLICATE_REFERENCE_SESSION", "DUPLICATE_REFERENCE_SLOT", "INVALID_REFERENCE_BAR", "REFERENCE_UNAVAILABLE_AT_DECISION"]).nullable(),
  sampleCount: z.number().int().min(0).max(20), sessionDates: z.array(z.string()).max(20),
  meanVolume: z.number().finite().positive().nullable(), meanVolumeExact: z.string().nullable(),
}).strict();

export const PaeEntryInputSchema = z.object({
  session: z.object({ symbol: label, sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), openTime: epoch, closeTime: epoch, openingPrice: priceNumber }).strict(),
  mode: z.enum(["IMMEDIATE", "DELAYED"]), variant: z.enum(["PAE-R", "PAE-B"]),
  base: z.object({ startTime: epoch, endTime: epoch, decisionTime: epoch, high: priceNumber, low: priceNumber, width: priceNumber }).strict(),
  signal: z.object({ barEndTime: epoch, decisionTime: epoch, close: priceNumber, volume: z.number().finite().positive(), entryCeiling: priceNumber, volumeBaseline: volumeBaseline.nullable() }).strict(),
  quotes: z.array(z.object({
    symbol: label, eventTime: epoch, receivedTime: epoch, bid: signedMoney, ask: signedMoney,
    askSize: z.number().int().safe().min(0).max(1_000_000_000), lockedMarketConfirmed: z.boolean(), clockOffsetMs: z.number().finite(),
  }).strict()).max(10000),
  portfolio: z.object({
    accountId: label, availableTime: epoch, currency: z.literal("CAD"), sessionStartEquity: positiveMoney,
    markedEquity: positiveMoney, equityHighWater: positiveMoney, cashAvailable: money, openRisk: money,
    grossExposure: money, dayPnl: signedMoney, openAndPendingPositions: z.number().int().nonnegative(),
    symbolAlreadyOpen: z.boolean(), entryAttemptAlreadyUsed: z.boolean(), killSwitchActive: z.boolean(),
  }).strict().refine((portfolio) => positiveMoney.safeParse(portfolio.equityHighWater).success && positiveMoney.safeParse(portfolio.markedEquity).success && new D(portfolio.equityHighWater).gte(portfolio.markedEquity), "High-water equity cannot be below marked equity"),
  config: PaeEntryConfigSchema,
  asOf: epoch,
}).strict() satisfies z.ZodType<PaeEntryInput, z.ZodTypeDef, unknown>;

export const PaeControlEntryInputSchema = PaeEntryInputSchema.extend({
  researchOrigin: z.enum(["NO_PRESSURE_SUPPORT", "ORDINARY_BREAKOUT"]),
  controlVersion: z.literal(PAE_CONTROL_VERSION),
}).strict() satisfies z.ZodType<PaeControlEntryInput, z.ZodTypeDef, unknown>;
