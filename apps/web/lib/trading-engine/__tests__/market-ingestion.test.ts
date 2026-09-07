import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    marketInstrument: { upsert: vi.fn() },
    marketBar: { upsert: vi.fn() },
    marketQuoteSnapshot: { upsert: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  MARKET_INGESTION_REASON_CODES,
  normalizeProviderBar,
  normalizeProviderInstrument,
  normalizeProviderQuote,
  persistProviderBar,
  persistProviderInstrument,
  persistProviderQuote,
} from "@/lib/trading-engine/market-ingestion";

const prismaMock = prisma as unknown as {
  marketInstrument: { upsert: ReturnType<typeof vi.fn> };
  marketBar: { upsert: ReturnType<typeof vi.fn> };
  marketQuoteSnapshot: { upsert: ReturnType<typeof vi.fn> };
};

const receivedAt = "2026-09-06T14:00:05.000Z";
const providerTs = "2026-09-06T14:00:00.000Z";

const instrument = {
  provider: "test-provider",
  providerInstrumentId: "inst-1",
  symbol: " shop.to ",
  venue: "XTSE",
  currency: "CAD",
  securityType: "COMMON_SHARE",
  name: "Shopify Inc.",
  isEtf: false,
  status: "ACTIVE",
  lotSize: 100,
  tickSize: "0.01000000",
  validFrom: "2026-09-06T00:00:00.000Z",
  metadata: { source: "fixture" },
};

const bar = {
  provider: "test-provider",
  symbol: "shop.to",
  venue: "XTSE",
  interval: "FIVE_MINUTE",
  barStart: "2026-09-06T13:55:00.000Z",
  barEnd: "2026-09-06T14:00:00.000Z",
  open: "12.5000",
  high: "12.7000",
  low: "12.4000",
  close: "12.6000",
  volume: 100_000,
  vwap: "12.58000000",
  adjustmentVersion: "raw",
  dataVersion: "provider-v1",
  providerTs,
  receivedAt,
};

const quote = {
  provider: "test-provider",
  symbol: "shop.to",
  venue: "XTSE",
  currency: "CAD",
  bid: "12.5900",
  ask: "12.6100",
  last: "12.6000",
  volume: 500_000,
  tradingState: "ACTIVE",
  providerTs,
  receivedAt,
  dataVersion: "provider-v1",
};

describe("market ingestion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.marketInstrument.upsert.mockResolvedValue({ id: "instrument-1" });
    prismaMock.marketBar.upsert.mockResolvedValue({ id: "bar-1" });
    prismaMock.marketQuoteSnapshot.upsert.mockResolvedValue({ id: "quote-1" });
  });

  it("validates and normalizes point-in-time instruments", () => {
    expect(normalizeProviderInstrument(instrument)).toEqual(expect.objectContaining({
      symbol: "SHOP.TO",
      venue: "XTSE",
      currency: "CAD",
      status: "ACTIVE",
    }));

    expect(() => normalizeProviderInstrument({ ...instrument, venue: "XTSX" })).toThrow();
    expect(() => normalizeProviderInstrument({ ...instrument, currency: "USD" })).toThrow();
  });

  it("persists instruments idempotently by provider/symbol/venue/validFrom", async () => {
    await persistProviderInstrument(instrument);

    expect(prismaMock.marketInstrument.upsert).toHaveBeenCalledWith({
      where: {
        provider_symbol_venue_validFrom: {
          provider: "test-provider",
          symbol: "SHOP.TO",
          venue: "XTSE",
          validFrom: new Date("2026-09-06T00:00:00.000Z"),
        },
      },
      create: expect.objectContaining({ symbol: "SHOP.TO", validFrom: new Date("2026-09-06T00:00:00.000Z") }),
      update: expect.objectContaining({ status: "ACTIVE", metadata: { source: "fixture" } }),
    });
  });

  it("validates OHLC bars and quarantines stale, invalid, or out-of-order data", () => {
    expect(normalizeProviderBar(bar)).toEqual(expect.objectContaining({
      symbol: "SHOP.TO",
      qualityStatus: "VALID",
      qualityReasons: [],
    }));

    const stale = normalizeProviderBar({ ...bar, receivedAt: "2026-09-06T14:01:00.000Z" });
    expect(stale.qualityStatus).toBe("QUARANTINED");
    expect(stale.qualityReasons).toEqual([MARKET_INGESTION_REASON_CODES.staleData]);

    const invalidOhlc = normalizeProviderBar({ ...bar, high: "12.3000" });
    expect(invalidOhlc.qualityStatus).toBe("QUARANTINED");
    expect(invalidOhlc.qualityReasons).toContain(MARKET_INGESTION_REASON_CODES.invalidOhlc);

    const outOfOrder = normalizeProviderBar({ ...bar, barEnd: bar.barStart });
    expect(outOfOrder.qualityStatus).toBe("QUARANTINED");
    expect(outOfOrder.qualityReasons).toContain(MARKET_INGESTION_REASON_CODES.outOfOrderBar);

    expect(() => normalizeProviderBar({ ...bar, volume: -1 })).toThrow();
  });

  it("persists bars idempotently with provider/receive timestamps and data version", async () => {
    await persistProviderBar(bar);

    expect(prismaMock.marketBar.upsert).toHaveBeenCalledWith({
      where: {
        provider_symbol_venue_interval_barStart_dataVersion: {
          provider: "test-provider",
          symbol: "SHOP.TO",
          venue: "XTSE",
          interval: "FIVE_MINUTE",
          barStart: new Date("2026-09-06T13:55:00.000Z"),
          dataVersion: "provider-v1",
        },
      },
      create: expect.objectContaining({
        providerTs: new Date(providerTs),
        receivedAt: new Date(receivedAt),
        finalizedAt: new Date(receivedAt),
        qualityStatus: "VALID",
      }),
      update: expect.objectContaining({
        providerTs: new Date(providerTs),
        receivedAt: new Date(receivedAt),
        qualityStatus: "VALID",
      }),
    });
  });

  it("validates quotes/trading state and quarantines crossed or invalid quotes", () => {
    expect(normalizeProviderQuote(quote)).toEqual(expect.objectContaining({
      symbol: "SHOP.TO",
      tradingState: "ACTIVE",
      qualityStatus: "VALID",
    }));

    const crossed = normalizeProviderQuote({ ...quote, ask: "12.5800" });
    expect(crossed.qualityStatus).toBe("QUARANTINED");
    expect(crossed.qualityReasons).toEqual([MARKET_INGESTION_REASON_CODES.crossedQuote]);

    const invalidLast = normalizeProviderQuote({ ...quote, last: "0" });
    expect(invalidLast.qualityStatus).toBe("QUARANTINED");
    expect(invalidLast.qualityReasons).toEqual([MARKET_INGESTION_REASON_CODES.invalidPrice]);
  });

  it("persists quote snapshots idempotently and quarantines stale quotes", async () => {
    await persistProviderQuote({ ...quote, receivedAt: "2026-09-06T14:00:30.000Z" });

    expect(prismaMock.marketQuoteSnapshot.upsert).toHaveBeenCalledWith({
      where: {
        provider_symbol_venue_providerTs_dataVersion: {
          provider: "test-provider",
          symbol: "SHOP.TO",
          venue: "XTSE",
          providerTs: new Date(providerTs),
          dataVersion: "provider-v1",
        },
      },
      create: expect.objectContaining({
        receivedAt: new Date("2026-09-06T14:00:30.000Z"),
        qualityStatus: "QUARANTINED",
        qualityReasons: [MARKET_INGESTION_REASON_CODES.staleData],
      }),
      update: expect.objectContaining({
        receivedAt: new Date("2026-09-06T14:00:30.000Z"),
        qualityStatus: "QUARANTINED",
        qualityReasons: [MARKET_INGESTION_REASON_CODES.staleData],
      }),
    });
  });
});
