-- CreateEnum
CREATE TYPE "TradePlanStatus" AS ENUM ('PLANNED', 'ACTIVE', 'CANCELED', 'COMPLETED', 'EXPIRED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ExecutionIntentStatus" AS ENUM ('PENDING', 'SUBMITTED', 'ACKNOWLEDGED', 'REJECTED', 'CANCELED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TradeEpisodeStatus" AS ENUM ('OPEN', 'CLOSED', 'CANCELED', 'FAULTED');

-- CreateEnum
CREATE TYPE "OrderLegRole" AS ENUM ('ENTRY', 'PROTECTIVE_STOP', 'TARGET', 'TIME_EXIT', 'EMERGENCY_EXIT');

-- CreateTable
CREATE TABLE "trade_plan_records" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "qualityDecisionId" TEXT NOT NULL,
    "riskDecisionId" TEXT NOT NULL,
    "profileVersionId" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "entryOrder" JSONB NOT NULL,
    "protectiveStop" JSONB NOT NULL,
    "targetOrder" JSONB NOT NULL,
    "timeExitAt" TIMESTAMP(3) NOT NULL,
    "status" "TradePlanStatus" NOT NULL DEFAULT 'PLANNED',
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "trade_plan_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_intent_records" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "orderId" TEXT,
    "orderLegRole" "OrderLegRole" NOT NULL,
    "orderPayload" JSONB NOT NULL,
    "status" "ExecutionIntentStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "terminalAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "execution_intent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_episodes" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "status" "TradeEpisodeStatus" NOT NULL DEFAULT 'OPEN',
    "plannedRiskAmount" DECIMAL(18,4),
    "realizedPnl" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "mae" DECIMAL(18,4),
    "mfe" DECIMAL(18,4),
    "openedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "exitReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trade_episodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_order_legs" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "orderId" TEXT,
    "role" "OrderLegRole" NOT NULL,
    "intendedQty" DECIMAL(18,8) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trade_order_legs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fill_attributions" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "orderLegId" TEXT NOT NULL,
    "fillId" TEXT NOT NULL,
    "qty" DECIMAL(18,8) NOT NULL,
    "price" DECIMAL(18,4) NOT NULL,
    "commission" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "attributedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fill_attributions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trade_plan_records_riskDecisionId_key" ON "trade_plan_records"("riskDecisionId");

-- CreateIndex
CREATE UNIQUE INDEX "trade_plan_records_idempotencyKey_key" ON "trade_plan_records"("idempotencyKey");

-- CreateIndex
CREATE INDEX "trade_plan_records_accountId_status_createdAt_idx" ON "trade_plan_records"("accountId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "trade_plan_records_symbol_status_idx" ON "trade_plan_records"("symbol", "status");

-- CreateIndex
CREATE INDEX "trade_plan_records_qualityDecisionId_idx" ON "trade_plan_records"("qualityDecisionId");

-- CreateIndex
CREATE INDEX "trade_plan_records_signalId_idx" ON "trade_plan_records"("signalId");

-- CreateIndex
CREATE UNIQUE INDEX "execution_intent_records_idempotencyKey_key" ON "execution_intent_records"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "execution_intent_records_planId_orderLegRole_key" ON "execution_intent_records"("planId", "orderLegRole");

-- CreateIndex
CREATE INDEX "execution_intent_records_accountId_status_expiresAt_idx" ON "execution_intent_records"("accountId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "execution_intent_records_orderId_idx" ON "execution_intent_records"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "trade_episodes_planId_key" ON "trade_episodes"("planId");

-- CreateIndex
CREATE INDEX "trade_episodes_accountId_status_createdAt_idx" ON "trade_episodes"("accountId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "trade_episodes_symbol_status_idx" ON "trade_episodes"("symbol", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trade_order_legs_tradeId_role_key" ON "trade_order_legs"("tradeId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "trade_order_legs_orderId_key" ON "trade_order_legs"("orderId");

-- CreateIndex
CREATE INDEX "trade_order_legs_planId_role_idx" ON "trade_order_legs"("planId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "fill_attributions_fillId_key" ON "fill_attributions"("fillId");

-- CreateIndex
CREATE INDEX "fill_attributions_tradeId_attributedAt_idx" ON "fill_attributions"("tradeId", "attributedAt");

-- CreateIndex
CREATE INDEX "fill_attributions_orderLegId_idx" ON "fill_attributions"("orderLegId");

-- AddForeignKey
ALTER TABLE "trade_plan_records" ADD CONSTRAINT "trade_plan_records_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_plan_records" ADD CONSTRAINT "trade_plan_records_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "setup_signal_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_plan_records" ADD CONSTRAINT "trade_plan_records_qualityDecisionId_fkey" FOREIGN KEY ("qualityDecisionId") REFERENCES "quality_decision_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_plan_records" ADD CONSTRAINT "trade_plan_records_riskDecisionId_fkey" FOREIGN KEY ("riskDecisionId") REFERENCES "risk_decision_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_plan_records" ADD CONSTRAINT "trade_plan_records_profileVersionId_fkey" FOREIGN KEY ("profileVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_plan_records" ADD CONSTRAINT "trade_plan_records_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "risk_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_intent_records" ADD CONSTRAINT "execution_intent_records_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_intent_records" ADD CONSTRAINT "execution_intent_records_planId_fkey" FOREIGN KEY ("planId") REFERENCES "trade_plan_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_intent_records" ADD CONSTRAINT "execution_intent_records_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_episodes" ADD CONSTRAINT "trade_episodes_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_episodes" ADD CONSTRAINT "trade_episodes_planId_fkey" FOREIGN KEY ("planId") REFERENCES "trade_plan_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_order_legs" ADD CONSTRAINT "trade_order_legs_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade_episodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_order_legs" ADD CONSTRAINT "trade_order_legs_planId_fkey" FOREIGN KEY ("planId") REFERENCES "trade_plan_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_order_legs" ADD CONSTRAINT "trade_order_legs_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fill_attributions" ADD CONSTRAINT "fill_attributions_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade_episodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fill_attributions" ADD CONSTRAINT "fill_attributions_orderLegId_fkey" FOREIGN KEY ("orderLegId") REFERENCES "trade_order_legs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fill_attributions" ADD CONSTRAINT "fill_attributions_fillId_fkey" FOREIGN KEY ("fillId") REFERENCES "Fill"("id") ON DELETE CASCADE ON UPDATE CASCADE;
