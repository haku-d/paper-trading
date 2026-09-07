import { z } from "zod";
import { prisma } from "@/lib/db";

const decimalString = z.string().regex(/^\d+(?:\.\d+)?$/, "Expected a non-negative decimal string");
const positiveDecimalString = decimalString.refine((value) => Number(value) > 0, "Expected a positive decimal string");
const nonNegativeInteger = z.number().int().nonnegative();

const metadataSchema = z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).default({});

export const MARKET_INGESTION_REASON_CODES = {
  invalidVenue: "MARKET_INVALID_VENUE",
  invalidCurrency: "MARKET_INVALID_CURRENCY",
  invalidPrice: "MARKET_INVALID_PRICE",
  invalidOhlc: "MARKET_INVALID_OHLC",
  negativeVolume: "MARKET_NEGATIVE_VOLUME",
  crossedQuote: "MARKET_CROSSED_QUOTE",
  staleData: "MARKET_STALE_DATA",
  outOfOrderBar: "MARKET_OUT_OF_ORDER_BAR",
  unsupportedInterval: "MARKET_UNSUPPORTED_INTERVAL",
} as const;

export type MarketIngestionReasonCode = typeof MARKET_INGESTION_REASON_CODES[keyof typeof MARKET_INGESTION_REASON_CODES];

export const ProviderInstrumentSchema = z.object({
  provider: z.string().min(1),
  providerInstrumentId: z.string().min(1).optional(),
  symbol: z.string().min(1),
  venue: z.literal("XTSE"),
  currency: z.literal("CAD"),
  securityType: z.string().min(1),
  name: z.string().min(1).optional(),
  isEtf: z.boolean().default(false),
  status: z.enum(["ACTIVE", "HALTED", "SUSPENDED", "DELISTED", "UNKNOWN"]),
  lotSize: z.number().int().positive().optional(),
  tickSize: positiveDecimalString.optional(),
  validFrom: z.string().datetime(),
  validTo: z.string().datetime().nullable().optional(),
  metadata: metadataSchema,
}).strict();

export type ProviderInstrument = z.infer<typeof ProviderInstrumentSchema>;

export const ProviderBarSchema = z.object({
  provider: z.string().min(1),
  symbol: z.string().min(1),
  venue: z.literal("XTSE"),
  interval: z.enum(["ONE_DAY", "FIVE_MINUTE"]),
  barStart: z.string().datetime(),
  barEnd: z.string().datetime(),
  open: decimalString,
  high: decimalString,
  low: decimalString,
  close: decimalString,
  volume: nonNegativeInteger,
  vwap: positiveDecimalString.nullable().optional(),
  adjustmentVersion: z.string().min(1).default("raw"),
  dataVersion: z.string().min(1),
  providerTs: z.string().datetime(),
  receivedAt: z.string().datetime(),
}).strict();

export type ProviderBar = z.infer<typeof ProviderBarSchema>;

export const ProviderQuoteSchema = z.object({
  provider: z.string().min(1),
  symbol: z.string().min(1),
  venue: z.literal("XTSE"),
  currency: z.literal("CAD"),
  bid: decimalString.nullable().optional(),
  ask: decimalString.nullable().optional(),
  last: decimalString,
  volume: nonNegativeInteger.nullable().optional(),
  tradingState: z.enum(["ACTIVE", "HALTED", "SUSPENDED", "DELISTED", "UNKNOWN"]),
  providerTs: z.string().datetime(),
  receivedAt: z.string().datetime(),
  dataVersion: z.string().min(1),
}).strict();

export type ProviderQuote = z.infer<typeof ProviderQuoteSchema>;

export type MarketQualityStatus = "VALID" | "QUARANTINED";

export type NormalizedMarketBar = ProviderBar & {
  qualityStatus: MarketQualityStatus;
  qualityReasons: MarketIngestionReasonCode[];
};

export type NormalizedMarketQuote = ProviderQuote & {
  qualityStatus: MarketQualityStatus;
  qualityReasons: MarketIngestionReasonCode[];
};

type IngestionPrisma = typeof prisma & {
  marketInstrument: { upsert(args: unknown): Promise<unknown> };
  marketBar: { upsert(args: unknown): Promise<unknown> };
  marketQuoteSnapshot: { upsert(args: unknown): Promise<unknown> };
};

function db(): IngestionPrisma {
  return prisma as IngestionPrisma;
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

function ageMs(providerTs: string, receivedAt: string): number {
  return Date.parse(receivedAt) - Date.parse(providerTs);
}

export function normalizeProviderInstrument(input: unknown): ProviderInstrument {
  const parsed = ProviderInstrumentSchema.parse(input);
  return { ...parsed, symbol: normalizeSymbol(parsed.symbol) };
}

export function normalizeProviderBar(input: unknown, options: { maxAgeMs?: number } = {}): NormalizedMarketBar {
  const parsed = ProviderBarSchema.parse(input);
  const qualityReasons: MarketIngestionReasonCode[] = [];
  const maxAgeMs = options.maxAgeMs ?? 30_000;
  const start = Date.parse(parsed.barStart);
  const end = Date.parse(parsed.barEnd);
  const open = Number(parsed.open);
  const high = Number(parsed.high);
  const low = Number(parsed.low);
  const close = Number(parsed.close);

  if (end <= start) qualityReasons.push(MARKET_INGESTION_REASON_CODES.outOfOrderBar);
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0) {
    qualityReasons.push(MARKET_INGESTION_REASON_CODES.invalidPrice);
  }
  if (low > high || open < low || open > high || close < low || close > high) {
    qualityReasons.push(MARKET_INGESTION_REASON_CODES.invalidOhlc);
  }
  if (ageMs(parsed.providerTs, parsed.receivedAt) > maxAgeMs) {
    qualityReasons.push(MARKET_INGESTION_REASON_CODES.staleData);
  }

  return {
    ...parsed,
    symbol: normalizeSymbol(parsed.symbol),
    qualityStatus: qualityReasons.length > 0 ? "QUARANTINED" : "VALID",
    qualityReasons,
  };
}

export function normalizeProviderQuote(input: unknown, options: { maxAgeMs?: number } = {}): NormalizedMarketQuote {
  const parsed = ProviderQuoteSchema.parse(input);
  const qualityReasons: MarketIngestionReasonCode[] = [];
  const maxAgeMs = options.maxAgeMs ?? 10_000;
  const bid = parsed.bid == null ? null : Number(parsed.bid);
  const ask = parsed.ask == null ? null : Number(parsed.ask);
  const last = Number(parsed.last);

  if (last <= 0 || bid === 0 || ask === 0) qualityReasons.push(MARKET_INGESTION_REASON_CODES.invalidPrice);
  if (bid !== null && ask !== null && ask < bid) qualityReasons.push(MARKET_INGESTION_REASON_CODES.crossedQuote);
  if (ageMs(parsed.providerTs, parsed.receivedAt) > maxAgeMs) {
    qualityReasons.push(MARKET_INGESTION_REASON_CODES.staleData);
  }

  return {
    ...parsed,
    symbol: normalizeSymbol(parsed.symbol),
    qualityStatus: qualityReasons.length > 0 ? "QUARANTINED" : "VALID",
    qualityReasons,
  };
}

export async function persistProviderInstrument(input: unknown): Promise<unknown> {
  const instrument = normalizeProviderInstrument(input);
  return db().marketInstrument.upsert({
    where: {
      provider_symbol_venue_validFrom: {
        provider: instrument.provider,
        symbol: instrument.symbol,
        venue: instrument.venue,
        validFrom: new Date(instrument.validFrom),
      },
    },
    create: {
      ...instrument,
      validFrom: new Date(instrument.validFrom),
      validTo: instrument.validTo ? new Date(instrument.validTo) : null,
      tickSize: instrument.tickSize ?? null,
    },
    update: {
      providerInstrumentId: instrument.providerInstrumentId ?? null,
      currency: instrument.currency,
      securityType: instrument.securityType,
      name: instrument.name ?? null,
      isEtf: instrument.isEtf,
      status: instrument.status,
      lotSize: instrument.lotSize ?? null,
      tickSize: instrument.tickSize ?? null,
      validTo: instrument.validTo ? new Date(instrument.validTo) : null,
      metadata: instrument.metadata,
    },
  });
}

export async function persistProviderBar(input: unknown, options: { maxAgeMs?: number } = {}): Promise<unknown> {
  const bar = normalizeProviderBar(input, options);
  return db().marketBar.upsert({
    where: {
      provider_symbol_venue_interval_barStart_dataVersion: {
        provider: bar.provider,
        symbol: bar.symbol,
        venue: bar.venue,
        interval: bar.interval,
        barStart: new Date(bar.barStart),
        dataVersion: bar.dataVersion,
      },
    },
    create: {
      provider: bar.provider,
      symbol: bar.symbol,
      venue: bar.venue,
      interval: bar.interval,
      barStart: new Date(bar.barStart),
      barEnd: new Date(bar.barEnd),
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: BigInt(bar.volume),
      vwap: bar.vwap ?? null,
      adjustmentVersion: bar.adjustmentVersion,
      dataVersion: bar.dataVersion,
      providerTs: new Date(bar.providerTs),
      receivedAt: new Date(bar.receivedAt),
      finalizedAt: bar.qualityStatus === "VALID" ? new Date(bar.receivedAt) : null,
      qualityStatus: bar.qualityStatus,
      qualityReasons: bar.qualityReasons,
    },
    update: {
      barEnd: new Date(bar.barEnd),
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: BigInt(bar.volume),
      vwap: bar.vwap ?? null,
      adjustmentVersion: bar.adjustmentVersion,
      providerTs: new Date(bar.providerTs),
      receivedAt: new Date(bar.receivedAt),
      finalizedAt: bar.qualityStatus === "VALID" ? new Date(bar.receivedAt) : null,
      qualityStatus: bar.qualityStatus,
      qualityReasons: bar.qualityReasons,
    },
  });
}

export async function persistProviderQuote(input: unknown, options: { maxAgeMs?: number } = {}): Promise<unknown> {
  const quote = normalizeProviderQuote(input, options);
  return db().marketQuoteSnapshot.upsert({
    where: {
      provider_symbol_venue_providerTs_dataVersion: {
        provider: quote.provider,
        symbol: quote.symbol,
        venue: quote.venue,
        providerTs: new Date(quote.providerTs),
        dataVersion: quote.dataVersion,
      },
    },
    create: {
      provider: quote.provider,
      symbol: quote.symbol,
      venue: quote.venue,
      currency: quote.currency,
      bid: quote.bid ?? null,
      ask: quote.ask ?? null,
      last: quote.last,
      volume: quote.volume == null ? null : BigInt(quote.volume),
      tradingState: quote.tradingState,
      providerTs: new Date(quote.providerTs),
      receivedAt: new Date(quote.receivedAt),
      dataVersion: quote.dataVersion,
      qualityStatus: quote.qualityStatus,
      qualityReasons: quote.qualityReasons,
    },
    update: {
      currency: quote.currency,
      bid: quote.bid ?? null,
      ask: quote.ask ?? null,
      last: quote.last,
      volume: quote.volume == null ? null : BigInt(quote.volume),
      tradingState: quote.tradingState,
      receivedAt: new Date(quote.receivedAt),
      qualityStatus: quote.qualityStatus,
      qualityReasons: quote.qualityReasons,
    },
  });
}
