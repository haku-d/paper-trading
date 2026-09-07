-- CreateEnum
CREATE TYPE "RiskDecisionOutcome" AS ENUM ('APPROVE', 'REJECT');

-- CreateEnum
CREATE TYPE "RiskReservationStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "KillSwitchScope" AS ENUM ('GLOBAL', 'ACCOUNT', 'STRATEGY');

-- CreateTable
CREATE TABLE "risk_policy_versions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "profileVersionId" TEXT,
    "schemaVersion" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "risk_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_decision_records" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "qualityDecisionId" TEXT,
    "profileVersionId" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "outcome" "RiskDecisionOutcome" NOT NULL,
    "symbol" TEXT NOT NULL,
    "approvedQty" DECIMAL(18,8),
    "riskAmount" DECIMAL(18,4),
    "buyingPowerRequired" DECIMAL(18,4),
    "reasonCodes" JSONB NOT NULL DEFAULT '[]',
    "inputSnapshot" JSONB NOT NULL DEFAULT '{}',
    "decidedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "risk_decision_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_reservations" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "riskDecisionId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "status" "RiskReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "quantity" DECIMAL(18,8) NOT NULL,
    "riskAmount" DECIMAL(18,4) NOT NULL,
    "cashAmount" DECIMAL(18,4) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "releaseReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "risk_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_risk_states" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "realizedPnl" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "openRiskAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "grossExposureAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "consecutiveLosses" INTEGER NOT NULL DEFAULT 0,
    "entriesApproved" INTEGER NOT NULL DEFAULT 0,
    "entriesRejected" INTEGER NOT NULL DEFAULT 0,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "lockReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_risk_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "engine_kill_switches" (
    "id" TEXT NOT NULL,
    "scope" "KillSwitchScope" NOT NULL,
    "accountId" TEXT,
    "strategyVersionId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "reasonCode" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "activatedBy" TEXT,
    "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedBy" TEXT,
    "clearedAt" TIMESTAMP(3),

    CONSTRAINT "engine_kill_switches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "risk_policy_versions_key_key" ON "risk_policy_versions"("key");

-- CreateIndex
CREATE INDEX "risk_policy_versions_active_key_idx" ON "risk_policy_versions"("active", "key");

-- CreateIndex
CREATE INDEX "risk_policy_versions_profileVersionId_idx" ON "risk_policy_versions"("profileVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "risk_decision_records_qualityDecisionId_policyVersionId_key" ON "risk_decision_records"("qualityDecisionId", "policyVersionId");

-- CreateIndex
CREATE INDEX "risk_decision_records_accountId_outcome_decidedAt_idx" ON "risk_decision_records"("accountId", "outcome", "decidedAt");

-- CreateIndex
CREATE INDEX "risk_decision_records_symbol_decidedAt_idx" ON "risk_decision_records"("symbol", "decidedAt");

-- CreateIndex
CREATE INDEX "risk_decision_records_profileVersionId_idx" ON "risk_decision_records"("profileVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "risk_reservations_riskDecisionId_key" ON "risk_reservations"("riskDecisionId");

-- CreateIndex
CREATE UNIQUE INDEX "risk_reservations_idempotencyKey_key" ON "risk_reservations"("idempotencyKey");

-- CreateIndex
CREATE INDEX "risk_reservations_accountId_status_expiresAt_idx" ON "risk_reservations"("accountId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "risk_reservations_symbol_status_idx" ON "risk_reservations"("symbol", "status");

-- CreateIndex
CREATE UNIQUE INDEX "daily_risk_states_accountId_sessionId_key" ON "daily_risk_states"("accountId", "sessionId");

-- CreateIndex
CREATE INDEX "daily_risk_states_locked_updatedAt_idx" ON "daily_risk_states"("locked", "updatedAt");

-- CreateIndex
CREATE INDEX "engine_kill_switches_scope_active_activatedAt_idx" ON "engine_kill_switches"("scope", "active", "activatedAt");

-- CreateIndex
CREATE INDEX "engine_kill_switches_accountId_active_idx" ON "engine_kill_switches"("accountId", "active");

-- CreateIndex
CREATE INDEX "engine_kill_switches_strategyVersionId_active_idx" ON "engine_kill_switches"("strategyVersionId", "active");

-- AddForeignKey
ALTER TABLE "risk_policy_versions" ADD CONSTRAINT "risk_policy_versions_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_decision_records" ADD CONSTRAINT "risk_decision_records_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_decision_records" ADD CONSTRAINT "risk_decision_records_qualityDecisionId_fkey" FOREIGN KEY ("qualityDecisionId") REFERENCES "quality_decision_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_decision_records" ADD CONSTRAINT "risk_decision_records_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_decision_records" ADD CONSTRAINT "risk_decision_records_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "risk_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_reservations" ADD CONSTRAINT "risk_reservations_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_reservations" ADD CONSTRAINT "risk_reservations_riskDecisionId_fkey" FOREIGN KEY ("riskDecisionId") REFERENCES "risk_decision_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_risk_states" ADD CONSTRAINT "daily_risk_states_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_risk_states" ADD CONSTRAINT "daily_risk_states_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "market_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_kill_switches" ADD CONSTRAINT "engine_kill_switches_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "engine_kill_switches" ADD CONSTRAINT "engine_kill_switches_strategyVersionId_fkey" FOREIGN KEY ("strategyVersionId") REFERENCES "strategy_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
