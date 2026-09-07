-- CreateEnum
CREATE TYPE "StrategyRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "ScannerName" AS ENUM ('MOMENTUM', 'BREAKOUT_CANDIDATE');

-- CreateEnum
CREATE TYPE "SetupType" AS ENUM ('BREAKOUT', 'BREAKOUT_RETEST', 'VWAP_RECLAIM', 'TREND_PULLBACK', 'RANGE_BREAK');

-- CreateEnum
CREATE TYPE "SetupSignalState" AS ENUM ('WATCHING', 'ARMED', 'TRIGGERED', 'EXPIRED', 'INVALIDATED');

-- CreateEnum
CREATE TYPE "QualityDecisionOutcome" AS ENUM ('PASS', 'REJECT');

-- CreateEnum
CREATE TYPE "TradeDirection" AS ENUM ('LONG');

-- CreateTable
CREATE TABLE "strategy_versions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "schemaVersion" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "strategy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "strategy_runs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "universeSnapshotId" TEXT,
    "strategyVersionId" TEXT NOT NULL,
    "profileVersionId" TEXT NOT NULL,
    "status" "StrategyRunStatus" NOT NULL DEFAULT 'PENDING',
    "trigger" TEXT NOT NULL,
    "sourceBarTime" TIMESTAMP(3),
    "inputSnapshot" JSONB NOT NULL DEFAULT '{}',
    "outputSummary" JSONB NOT NULL DEFAULT '{}',
    "faultReason" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "strategy_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanner_decisions" (
    "id" TEXT NOT NULL,
    "strategyRunId" TEXT,
    "universeSnapshotId" TEXT,
    "profileVersionId" TEXT NOT NULL,
    "strategyVersionId" TEXT NOT NULL,
    "scanner" "ScannerName" NOT NULL,
    "symbol" TEXT NOT NULL,
    "barTime" TIMESTAMP(3) NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "ruleResults" JSONB NOT NULL,
    "measuredValues" JSONB NOT NULL DEFAULT '{}',
    "reasonCodes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scanner_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "setup_signal_records" (
    "id" TEXT NOT NULL,
    "strategyRunId" TEXT,
    "universeSnapshotId" TEXT,
    "profileVersionId" TEXT NOT NULL,
    "strategyVersionId" TEXT NOT NULL,
    "setup" "SetupType" NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "symbol" TEXT NOT NULL,
    "barTime" TIMESTAMP(3) NOT NULL,
    "state" "SetupSignalState" NOT NULL,
    "triggerPrice" DECIMAL(18,4) NOT NULL,
    "invalidationPrice" DECIMAL(18,4) NOT NULL,
    "targetPrice" DECIMAL(18,4) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "evidence" JSONB NOT NULL,
    "reasonCodes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "setup_signal_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "score_card_records" (
    "id" TEXT NOT NULL,
    "strategyRunId" TEXT,
    "universeSnapshotId" TEXT,
    "signalId" TEXT,
    "profileVersionId" TEXT NOT NULL,
    "strategyVersionId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "barTime" TIMESTAMP(3) NOT NULL,
    "total" INTEGER NOT NULL,
    "factors" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "score_card_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_decision_records" (
    "id" TEXT NOT NULL,
    "strategyRunId" TEXT,
    "universeSnapshotId" TEXT,
    "signalId" TEXT,
    "scoreCardId" TEXT,
    "profileVersionId" TEXT NOT NULL,
    "strategyVersionId" TEXT NOT NULL,
    "outcome" "QualityDecisionOutcome" NOT NULL,
    "symbol" TEXT NOT NULL,
    "barTime" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL,
    "reasonCodes" JSONB NOT NULL DEFAULT '[]',
    "inputSnapshot" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_decision_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "strategy_versions_key_key" ON "strategy_versions"("key");

-- CreateIndex
CREATE INDEX "strategy_versions_active_key_idx" ON "strategy_versions"("active", "key");

-- CreateIndex
CREATE INDEX "strategy_runs_userId_startedAt_idx" ON "strategy_runs"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "strategy_runs_accountId_status_startedAt_idx" ON "strategy_runs"("accountId", "status", "startedAt");

-- CreateIndex
CREATE INDEX "strategy_runs_sessionId_strategyVersionId_idx" ON "strategy_runs"("sessionId", "strategyVersionId");

-- CreateIndex
CREATE INDEX "strategy_runs_universeSnapshotId_idx" ON "strategy_runs"("universeSnapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "scanner_decisions_profileVersionId_strategyVersionId_scanner_symbol_barTime_key" ON "scanner_decisions"("profileVersionId", "strategyVersionId", "scanner", "symbol", "barTime");

-- CreateIndex
CREATE INDEX "scanner_decisions_symbol_barTime_idx" ON "scanner_decisions"("symbol", "barTime");

-- CreateIndex
CREATE INDEX "scanner_decisions_universeSnapshotId_scanner_passed_idx" ON "scanner_decisions"("universeSnapshotId", "scanner", "passed");

-- CreateIndex
CREATE INDEX "scanner_decisions_strategyRunId_idx" ON "scanner_decisions"("strategyRunId");

-- CreateIndex
CREATE UNIQUE INDEX "setup_signal_records_profileVersionId_strategyVersionId_setup_symbol_barTime_key" ON "setup_signal_records"("profileVersionId", "strategyVersionId", "setup", "symbol", "barTime");

-- CreateIndex
CREATE INDEX "setup_signal_records_symbol_state_expiresAt_idx" ON "setup_signal_records"("symbol", "state", "expiresAt");

-- CreateIndex
CREATE INDEX "setup_signal_records_universeSnapshotId_state_idx" ON "setup_signal_records"("universeSnapshotId", "state");

-- CreateIndex
CREATE INDEX "setup_signal_records_strategyRunId_idx" ON "setup_signal_records"("strategyRunId");

-- CreateIndex
CREATE UNIQUE INDEX "score_card_records_profileVersionId_strategyVersionId_symbol_barTime_key" ON "score_card_records"("profileVersionId", "strategyVersionId", "symbol", "barTime");

-- CreateIndex
CREATE INDEX "score_card_records_signalId_idx" ON "score_card_records"("signalId");

-- CreateIndex
CREATE INDEX "score_card_records_total_idx" ON "score_card_records"("total");

-- CreateIndex
CREATE INDEX "score_card_records_strategyRunId_idx" ON "score_card_records"("strategyRunId");

-- CreateIndex
CREATE UNIQUE INDEX "quality_decision_records_profileVersionId_strategyVersionId_symbol_barTime_key" ON "quality_decision_records"("profileVersionId", "strategyVersionId", "symbol", "barTime");

-- CreateIndex
CREATE INDEX "quality_decision_records_outcome_decidedAt_idx" ON "quality_decision_records"("outcome", "decidedAt");

-- CreateIndex
CREATE INDEX "quality_decision_records_signalId_idx" ON "quality_decision_records"("signalId");

-- CreateIndex
CREATE INDEX "quality_decision_records_scoreCardId_idx" ON "quality_decision_records"("scoreCardId");

-- CreateIndex
CREATE INDEX "quality_decision_records_strategyRunId_idx" ON "quality_decision_records"("strategyRunId");

-- AddForeignKey
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "market_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_universeSnapshotId_fkey" FOREIGN KEY ("universeSnapshotId") REFERENCES "universe_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanner_decisions" ADD CONSTRAINT "scanner_decisions_strategyRunId_fkey" FOREIGN KEY ("strategyRunId") REFERENCES "strategy_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanner_decisions" ADD CONSTRAINT "scanner_decisions_universeSnapshotId_fkey" FOREIGN KEY ("universeSnapshotId") REFERENCES "universe_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanner_decisions" ADD CONSTRAINT "scanner_decisions_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanner_decisions" ADD CONSTRAINT "scanner_decisions_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setup_signal_records" ADD CONSTRAINT "setup_signal_records_strategyRunId_fkey" FOREIGN KEY ("strategyRunId") REFERENCES "strategy_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setup_signal_records" ADD CONSTRAINT "setup_signal_records_universeSnapshotId_fkey" FOREIGN KEY ("universeSnapshotId") REFERENCES "universe_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setup_signal_records" ADD CONSTRAINT "setup_signal_records_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setup_signal_records" ADD CONSTRAINT "setup_signal_records_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "score_card_records" ADD CONSTRAINT "score_card_records_strategyRunId_fkey" FOREIGN KEY ("strategyRunId") REFERENCES "strategy_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "score_card_records" ADD CONSTRAINT "score_card_records_universeSnapshotId_fkey" FOREIGN KEY ("universeSnapshotId") REFERENCES "universe_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "score_card_records" ADD CONSTRAINT "score_card_records_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "setup_signal_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "score_card_records" ADD CONSTRAINT "score_card_records_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "score_card_records" ADD CONSTRAINT "score_card_records_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_decision_records" ADD CONSTRAINT "quality_decision_records_strategyRunId_fkey" FOREIGN KEY ("strategyRunId") REFERENCES "strategy_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_decision_records" ADD CONSTRAINT "quality_decision_records_universeSnapshotId_fkey" FOREIGN KEY ("universeSnapshotId") REFERENCES "universe_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_decision_records" ADD CONSTRAINT "quality_decision_records_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "setup_signal_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_decision_records" ADD CONSTRAINT "quality_decision_records_scoreCardId_fkey" FOREIGN KEY ("scoreCardId") REFERENCES "score_card_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_decision_records" ADD CONSTRAINT "quality_decision_records_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_decision_records" ADD CONSTRAINT "quality_decision_records_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
