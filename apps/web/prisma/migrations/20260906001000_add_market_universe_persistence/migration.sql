-- CreateEnum
CREATE TYPE "MarketSessionStatus" AS ENUM ('SCHEDULED', 'OPEN', 'CLOSED', 'EARLY_CLOSE', 'HOLIDAY');

-- CreateEnum
CREATE TYPE "MarketInstrumentStatus" AS ENUM ('ACTIVE', 'HALTED', 'SUSPENDED', 'DELISTED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MarketBarInterval" AS ENUM ('ONE_DAY', 'FIVE_MINUTE');

-- CreateEnum
CREATE TYPE "MarketDataQualityStatus" AS ENUM ('VALID', 'QUARANTINED');

-- CreateTable
CREATE TABLE "market_instruments" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerInstrumentId" TEXT,
    "symbol" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "securityType" TEXT NOT NULL,
    "name" TEXT,
    "isEtf" BOOLEAN NOT NULL DEFAULT false,
    "status" "MarketInstrumentStatus" NOT NULL DEFAULT 'UNKNOWN',
    "lotSize" INTEGER,
    "tickSize" DECIMAL(18,8),
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "market_instruments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "market_sessions" (
    "id" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "sessionDate" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "openAt" TIMESTAMP(3),
    "closeAt" TIMESTAMP(3),
    "forcedExitAt" TIMESTAMP(3),
    "status" "MarketSessionStatus" NOT NULL,
    "isEarlyClose" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "market_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "market_bars" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "interval" "MarketBarInterval" NOT NULL,
    "barStart" TIMESTAMP(3) NOT NULL,
    "barEnd" TIMESTAMP(3) NOT NULL,
    "open" DECIMAL(18,4) NOT NULL,
    "high" DECIMAL(18,4) NOT NULL,
    "low" DECIMAL(18,4) NOT NULL,
    "close" DECIMAL(18,4) NOT NULL,
    "volume" BIGINT NOT NULL,
    "vwap" DECIMAL(18,8),
    "adjustmentVersion" TEXT NOT NULL DEFAULT 'raw',
    "dataVersion" TEXT NOT NULL,
    "providerTs" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "finalizedAt" TIMESTAMP(3),
    "qualityStatus" "MarketDataQualityStatus" NOT NULL DEFAULT 'VALID',
    "qualityReasons" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_bars_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "universe_snapshots" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "profileVersionId" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "snapshotAt" TIMESTAMP(3) NOT NULL,
    "dataVersion" TEXT NOT NULL,
    "thresholdValues" JSONB NOT NULL,
    "reasonSummary" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "universe_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "universe_memberships" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "instrumentId" TEXT,
    "symbol" TEXT NOT NULL,
    "included" BOOLEAN NOT NULL,
    "reasonCodes" JSONB NOT NULL DEFAULT '[]',
    "measuredValues" JSONB NOT NULL,
    "thresholdValues" JSONB NOT NULL,
    "evaluatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "universe_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "market_instruments_provider_symbol_venue_validFrom_key" ON "market_instruments"("provider", "symbol", "venue", "validFrom");

-- CreateIndex
CREATE INDEX "market_instruments_symbol_venue_validFrom_idx" ON "market_instruments"("symbol", "venue", "validFrom");

-- CreateIndex
CREATE INDEX "market_instruments_providerInstrumentId_idx" ON "market_instruments"("providerInstrumentId");

-- CreateIndex
CREATE INDEX "market_instruments_status_venue_idx" ON "market_instruments"("status", "venue");

-- CreateIndex
CREATE UNIQUE INDEX "market_sessions_venue_sessionDate_key" ON "market_sessions"("venue", "sessionDate");

-- CreateIndex
CREATE INDEX "market_sessions_venue_status_sessionDate_idx" ON "market_sessions"("venue", "status", "sessionDate");

-- CreateIndex
CREATE UNIQUE INDEX "market_bars_provider_symbol_venue_interval_barStart_dataVersion_key" ON "market_bars"("provider", "symbol", "venue", "interval", "barStart", "dataVersion");

-- CreateIndex
CREATE INDEX "market_bars_symbol_venue_interval_barStart_idx" ON "market_bars"("symbol", "venue", "interval", "barStart");

-- CreateIndex
CREATE INDEX "market_bars_provider_interval_receivedAt_idx" ON "market_bars"("provider", "interval", "receivedAt");

-- CreateIndex
CREATE INDEX "market_bars_qualityStatus_receivedAt_idx" ON "market_bars"("qualityStatus", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "universe_snapshots_accountId_sessionId_profileVersionId_key" ON "universe_snapshots"("accountId", "sessionId", "profileVersionId");

-- CreateIndex
CREATE INDEX "universe_snapshots_userId_snapshotAt_idx" ON "universe_snapshots"("userId", "snapshotAt");

-- CreateIndex
CREATE INDEX "universe_snapshots_venue_snapshotAt_idx" ON "universe_snapshots"("venue", "snapshotAt");

-- CreateIndex
CREATE INDEX "universe_snapshots_profileVersionId_idx" ON "universe_snapshots"("profileVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "universe_memberships_snapshotId_symbol_key" ON "universe_memberships"("snapshotId", "symbol");

-- CreateIndex
CREATE INDEX "universe_memberships_symbol_included_idx" ON "universe_memberships"("symbol", "included");

-- CreateIndex
CREATE INDEX "universe_memberships_instrumentId_idx" ON "universe_memberships"("instrumentId");

-- AddForeignKey
ALTER TABLE "universe_snapshots" ADD CONSTRAINT "universe_snapshots_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "universe_snapshots" ADD CONSTRAINT "universe_snapshots_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "universe_snapshots" ADD CONSTRAINT "universe_snapshots_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "market_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "universe_snapshots" ADD CONSTRAINT "universe_snapshots_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "universe_memberships" ADD CONSTRAINT "universe_memberships_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "universe_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "universe_memberships" ADD CONSTRAINT "universe_memberships_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "market_instruments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
