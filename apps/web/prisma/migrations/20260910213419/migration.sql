/*
  Warnings:

  - You are about to drop the column `entryBarClose` on the `trade_episodes` table. All the data in the column will be lost.
  - You are about to drop the column `protectiveStopScheduledFor` on the `trade_episodes` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "trade_episodes_accountId_status_protectiveStopScheduledFor_idx";

-- AlterTable
ALTER TABLE "trade_episodes" DROP COLUMN "entryBarClose",
DROP COLUMN "protectiveStopScheduledFor";
