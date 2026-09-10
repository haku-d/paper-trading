-- AlterTable
ALTER TABLE "trade_episodes" ADD COLUMN "observationDeadline" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "trade_plan_records" ADD COLUMN "observationDeadline" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "trade_episodes_accountId_status_observationDeadline_idx"
  ON "trade_episodes"("accountId", "status", "observationDeadline");
