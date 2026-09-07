import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  MARKET_INGESTION_REASON_CODES,
  persistProviderBar,
  persistProviderInstrument,
  persistProviderQuote,
} from "@/lib/trading-engine/market-ingestion";

const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION_TESTS === "1";
const describePostgres = runPostgresIntegration ? describe : describe.skip;
const testRunId = `market-ingestion-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const symbol = `${testRunId.toUpperCase()}.TO`;

type IntegrationPrisma = typeof prisma & {
  marketInstrument: { deleteMany(args: unknown): Promise<unknown>; findMany(args: unknown): Promise<Array<{ symbol: string }>> };
  marketBar: { deleteMany(args: unknown): Promise<unknown>; findMany(args: unknown): Promise<Array<{ qualityStatus: string; qualityReasons: unknown }>> };
  marketQuoteSnapshot: { deleteMany(args: unknown): Promise<unknown>; findMany(args: unknown): Promise<Array<{ qualityStatus: string; qualityReasons: unknown }>> };
};

const db = prisma as IntegrationPrisma;

async function cleanup(): Promise<void> {
  await db.marketQuoteSnapshot.deleteMany({ where: { symbol } });
  await db.marketBar.deleteMany({ where: { symbol } });
  await db.marketInstrument.deleteMany({ where: { symbol } });
}

describePostgres("market ingestion against real PostgreSQL", () => {
  beforeEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    if (!runPostgresIntegration) return;
    await cleanup();
    await prisma.$disconnect();
  });

  it("idempotently upserts duplicate instruments, bars, and quotes", async () => {
    const instrument = {
      provider: "postgres-test-provider",
      providerInstrumentId: "inst-1",
      symbol,
      venue: "XTSE",
      currency: "CAD",
      securityType: "COMMON_SHARE",
      isEtf: false,
      status: "ACTIVE",
      validFrom: "2026-09-06T00:00:00.000Z",
      metadata: { testRunId },
    };
    const bar = {
      provider: "postgres-test-provider",
      symbol,
      venue: "XTSE",
      interval: "FIVE_MINUTE",
      barStart: "2026-09-06T13:55:00.000Z",
      barEnd: "2026-09-06T14:00:00.000Z",
      open: "12.5000",
      high: "12.7000",
      low: "12.4000",
      close: "12.6000",
      volume: 100_000,
      dataVersion: "provider-v1",
      providerTs: "2026-09-06T14:00:00.000Z",
      receivedAt: "2026-09-06T14:00:05.000Z",
    };
    const quote = {
      provider: "postgres-test-provider",
      symbol,
      venue: "XTSE",
      currency: "CAD",
      bid: "12.5900",
      ask: "12.6100",
      last: "12.6000",
      tradingState: "ACTIVE",
      providerTs: "2026-09-06T14:00:00.000Z",
      receivedAt: "2026-09-06T14:00:05.000Z",
      dataVersion: "provider-v1",
    };

    await Promise.all([persistProviderInstrument(instrument), persistProviderInstrument(instrument)]);
    await Promise.all([persistProviderBar(bar), persistProviderBar(bar)]);
    await Promise.all([persistProviderQuote(quote), persistProviderQuote(quote)]);

    await expect(db.marketInstrument.findMany({ where: { symbol } })).resolves.toHaveLength(1);
    await expect(db.marketBar.findMany({ where: { symbol } })).resolves.toHaveLength(1);
    await expect(db.marketQuoteSnapshot.findMany({ where: { symbol } })).resolves.toHaveLength(1);
  });

  it("persists quarantined bars and quote snapshots with reason codes", async () => {
    await persistProviderBar({
      provider: "postgres-test-provider",
      symbol,
      venue: "XTSE",
      interval: "FIVE_MINUTE",
      barStart: "2026-09-06T13:55:00.000Z",
      barEnd: "2026-09-06T13:55:00.000Z",
      open: "12.5000",
      high: "12.3000",
      low: "12.4000",
      close: "12.6000",
      volume: 100_000,
      dataVersion: "provider-v1",
      providerTs: "2026-09-06T14:00:00.000Z",
      receivedAt: "2026-09-06T14:01:00.000Z",
    });
    await persistProviderQuote({
      provider: "postgres-test-provider",
      symbol,
      venue: "XTSE",
      currency: "CAD",
      bid: "12.6100",
      ask: "12.5900",
      last: "12.6000",
      tradingState: "ACTIVE",
      providerTs: "2026-09-06T14:00:00.000Z",
      receivedAt: "2026-09-06T14:01:00.000Z",
      dataVersion: "provider-v1",
    });

    const [persistedBar] = await db.marketBar.findMany({ where: { symbol } });
    const [persistedQuote] = await db.marketQuoteSnapshot.findMany({ where: { symbol } });

    expect(persistedBar?.qualityStatus).toBe("QUARANTINED");
    expect(persistedBar?.qualityReasons).toEqual(expect.arrayContaining([
      MARKET_INGESTION_REASON_CODES.outOfOrderBar,
      MARKET_INGESTION_REASON_CODES.invalidOhlc,
      MARKET_INGESTION_REASON_CODES.staleData,
    ]));
    expect(persistedQuote?.qualityStatus).toBe("QUARANTINED");
    expect(persistedQuote?.qualityReasons).toEqual(expect.arrayContaining([
      MARKET_INGESTION_REASON_CODES.crossedQuote,
      MARKET_INGESTION_REASON_CODES.staleData,
    ]));
  });
});
