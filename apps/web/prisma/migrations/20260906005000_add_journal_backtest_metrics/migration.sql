-- CreateEnum
CREATE TYPE "EngineJournalEventType" AS ENUM ('SIGNAL_TRIGGERED', 'SIGNAL_REJECTED', 'TRADE_PLANNED', 'TRADE_REJECTED', 'ORDER_SUBMITTED', 'ORDER_FILLED', 'ORDER_CANCELED', 'TRADE_COMPLETED', 'RISK_RELEASED', 'ENGINE_FAULT');

-- CreateEnum
CREATE TYPE "BacktestRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "EngineMetricScope" AS ENUM ('ENGINE', 'ACCOUNT', 'PROFILE', 'STRATEGY', 'BACKTEST');

-- CreateTable
CREATE TABLE "engine_journal_entries" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "profileVersionId" TEXT,
    "strategyVersionId" TEXT,
    "tradeId" TEXT,
    "signalId" TEXT,
    "qualityDecisionId" TEXT,
    "riskDecisionId" TEXT,
    "planId" TEXT,
    "eventType" "EngineJournalEventType" NOT NULL,
    "symbol" TEXT,
    "reasonCodes" JSONB NOT NULL DEFAULT '[]',
    "payload" JSONB NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "engine_journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backtest_runs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT,
    "profileVersionId" TEXT NOT NULL,
    "strategyVersionId" TEXT NOT NULL,
    "status" "BacktestRunStatus" NOT NULL DEFAULT 'PENDING',
    "datasetVersion" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "randomSeed" TEXT NOT NULL,
    "metrics" JSONB NOT NULL DEFAULT '{}',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "faultReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backtest_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "engine_metrics" (
    "id" TEXT NOT NULL,
    "scope" "EngineMetricScope" NOT NULL,
    "scopeId" TEXT,
    "backtestId" TEXT,
    "name" TEXT NOT NULL,
    "value" DECIMAL(24,8) NOT NULL,
    "unit" TEXT,
    "tags" JSONB NOT NULL DEFAULT '{}',
    "measuredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "engine_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "engine_journal_entries_accountId_occurredAt_idx" ON "engine_journal_entries"("accountId", "occurredAt");

-- CreateIndex
CREATE INDEX "engine_journal_entries_eventType_occurredAt_idx" ON "engine_journal_entries"("eventType", "occurredAt");

-- CreateIndex
CREATE INDEX "engine_journal_entries_tradeId_occurredAt_idx" ON "engine_journal_entries"("tradeId", "occurredAt");

-- CreateIndex
CREATE INDEX "engine_journal_entries_symbol_occurredAt_idx" ON "engine_journal_entries"("symbol", "occurredAt");

-- CreateIndex
CREATE INDEX "backtest_runs_userId_startedAt_idx" ON "backtest_runs"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "backtest_runs_status_startedAt_idx" ON "backtest_runs"("status", "startedAt");

-- CreateIndex
CREATE INDEX "backtest_runs_profileVersionId_strategyVersionId_idx" ON "backtest_runs"("profileVersionId", "strategyVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "engine_metrics_scope_scopeId_name_measuredAt_key" ON "engine_metrics"("scope", "scopeId", "name", "measuredAt");

-- CreateIndex
CREATE INDEX "engine_metrics_name_measuredAt_idx" ON "engine_metrics"("name", "measuredAt");

-- CreateIndex
CREATE INDEX "engine_metrics_backtestId_idx" ON "engine_metrics"("backtestId");

-- AddForeignKey
ALTER TABLE "engine_journal_entries" ADD CONSTRAINT "engine_journal_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_journal_entries" ADD CONSTRAINT "engine_journal_entries_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_journal_entries" ADD CONSTRAINT "engine_journal_entries_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_journal_entries" ADD CONSTRAINT "engine_journal_entries_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_journal_entries" ADD CONSTRAINT "engine_journal_entries_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade_episodes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backtest_runs" ADD CONSTRAINT "backtest_runs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backtest_runs" ADD CONSTRAINT "backtest_runs_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backtest_runs" ADD CONSTRAINT "backtest_runs_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backtest_runs" ADD CONSTRAINT "backtest_runs_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_metrics" ADD CONSTRAINT "engine_metrics_backtestId_fkey" FOREIGN KEY ("backtestId") REFERENCES "backtest_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
