-- AlterTable
ALTER TABLE "trade_episodes"
  ADD COLUMN "continuationExtensionsUsed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastGateEvaluationAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "trade_episodes_accountId_status_lastGateEvaluationAt_idx"
  ON "trade_episodes"("accountId", "status", "lastGateEvaluationAt");