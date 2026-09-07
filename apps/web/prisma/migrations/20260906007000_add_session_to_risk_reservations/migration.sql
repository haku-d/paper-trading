-- AlterTable
ALTER TABLE "risk_reservations" ADD COLUMN "sessionId" TEXT;

-- CreateIndex
CREATE INDEX "risk_reservations_sessionId_idx" ON "risk_reservations"("sessionId");

-- AddForeignKey
ALTER TABLE "risk_reservations" ADD CONSTRAINT "risk_reservations_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "market_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
