CREATE TABLE "chart_signal_execution_leases" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "signalKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chart_signal_execution_leases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chart_signal_execution_leases_scopeKey_key"
ON "chart_signal_execution_leases"("scopeKey");

CREATE INDEX "chart_signal_execution_leases_accountId_expiresAt_idx"
ON "chart_signal_execution_leases"("accountId", "expiresAt");

ALTER TABLE "chart_signal_execution_leases"
ADD CONSTRAINT "chart_signal_execution_leases_accountId_fkey"
FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "chart_signal_sequence_records" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "strategyVersion" TEXT NOT NULL,
    "profileVersionId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "markerId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "markerTime" TIMESTAMP(3) NOT NULL,
    "signalKey" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "retryAfter" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chart_signal_sequence_records_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chart_signal_sequence_records_signalKey_key"
ON "chart_signal_sequence_records"("signalKey");

CREATE INDEX "chart_signal_sequence_records_accountId_symbol_strategyVersion_profileVersionId_direction_markerTime_idx"
ON "chart_signal_sequence_records"("accountId", "symbol", "strategyVersion", "profileVersionId", "direction", "markerTime");

CREATE INDEX "chart_signal_sequence_records_accountId_symbol_retryAfter_idx"
ON "chart_signal_sequence_records"("accountId", "symbol", "retryAfter");

ALTER TABLE "chart_signal_sequence_records"
ADD CONSTRAINT "chart_signal_sequence_records_accountId_fkey"
FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
