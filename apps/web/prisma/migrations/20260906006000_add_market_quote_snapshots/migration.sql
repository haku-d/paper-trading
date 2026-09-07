-- CreateTable
CREATE TABLE "market_quote_snapshots" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "bid" DECIMAL(18,4),
    "ask" DECIMAL(18,4),
    "last" DECIMAL(18,4) NOT NULL,
    "volume" BIGINT,
    "tradingState" "MarketInstrumentStatus" NOT NULL DEFAULT 'UNKNOWN',
    "providerTs" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "dataVersion" TEXT NOT NULL,
    "qualityStatus" "MarketDataQualityStatus" NOT NULL DEFAULT 'VALID',
    "qualityReasons" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_quote_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "market_quote_snapshots_provider_symbol_venue_providerTs_dataVersion_key" ON "market_quote_snapshots"("provider", "symbol", "venue", "providerTs", "dataVersion");

-- CreateIndex
CREATE INDEX "market_quote_snapshots_symbol_venue_providerTs_idx" ON "market_quote_snapshots"("symbol", "venue", "providerTs");

-- CreateIndex
CREATE INDEX "market_quote_snapshots_qualityStatus_receivedAt_idx" ON "market_quote_snapshots"("qualityStatus", "receivedAt");

-- CreateIndex
CREATE INDEX "market_quote_snapshots_tradingState_providerTs_idx" ON "market_quote_snapshots"("tradingState", "providerTs");
