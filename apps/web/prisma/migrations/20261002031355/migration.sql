/*
  Warnings:

  - You are about to drop the `chart_signal_execution_leases` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `chart_signal_sequence_records` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "chart_signal_execution_leases" DROP CONSTRAINT "chart_signal_execution_leases_accountId_fkey";

-- DropForeignKey
ALTER TABLE "chart_signal_sequence_records" DROP CONSTRAINT "chart_signal_sequence_records_accountId_fkey";

-- DropTable
DROP TABLE "chart_signal_execution_leases";

-- DropTable
DROP TABLE "chart_signal_sequence_records";
