-- AlterTable
ALTER TABLE "trade_episodes"
  ADD COLUMN "protectiveStopScheduledFor" TIMESTAMP(3),
  ADD COLUMN "entryBarClose" DECIMAL(18, 4);

-- CreateIndex
CREATE INDEX "trade_episodes_accountId_status_protectiveStopScheduledFor_idx"
  ON "trade_episodes"("accountId", status, "protectiveStopScheduledFor");
