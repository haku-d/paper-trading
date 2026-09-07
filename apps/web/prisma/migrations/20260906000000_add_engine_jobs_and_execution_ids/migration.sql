-- CreateEnum
CREATE TYPE "EngineJobStatus" AS ENUM ('PENDING', 'LEASED', 'COMPLETED', 'FAILED', 'DEAD_LETTER');

-- CreateEnum
CREATE TYPE "EngineOutboxStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED', 'DEAD_LETTER');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "providerTradeId" TEXT,
ADD COLUMN "providerRequestId" TEXT,
ADD COLUMN "executionAttemptId" TEXT;

-- CreateTable
CREATE TABLE "engine_jobs" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "queue" TEXT NOT NULL DEFAULT 'default',
    "payload" JSONB NOT NULL,
    "status" "EngineJobStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leasedBy" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "engine_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "engine_outbox_events" (
    "id" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "EngineOutboxStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedBy" TEXT,
    "lockExpiresAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "engine_outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_execution_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "orderId" TEXT,
    "externalOrderId" TEXT,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "provider_execution_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_providerTradeId_key" ON "Order"("providerTradeId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_providerRequestId_key" ON "Order"("providerRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_executionAttemptId_key" ON "Order"("executionAttemptId");

-- CreateIndex
CREATE INDEX "Order_accountId_status_submittedAt_idx" ON "Order"("accountId", "status", "submittedAt");

-- CreateIndex
CREATE UNIQUE INDEX "engine_jobs_idempotencyKey_key" ON "engine_jobs"("idempotencyKey");

-- CreateIndex
CREATE INDEX "engine_jobs_queue_status_runAt_priority_idx" ON "engine_jobs"("queue", "status", "runAt", "priority");

-- CreateIndex
CREATE INDEX "engine_jobs_leaseExpiresAt_idx" ON "engine_jobs"("leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "engine_outbox_events_idempotencyKey_key" ON "engine_outbox_events"("idempotencyKey");

-- CreateIndex
CREATE INDEX "engine_outbox_events_status_runAt_idx" ON "engine_outbox_events"("status", "runAt");

-- CreateIndex
CREATE INDEX "engine_outbox_events_lockExpiresAt_idx" ON "engine_outbox_events"("lockExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "provider_execution_events_provider_providerEventId_key" ON "provider_execution_events"("provider", "providerEventId");

-- CreateIndex
CREATE INDEX "provider_execution_events_provider_externalOrderId_idx" ON "provider_execution_events"("provider", "externalOrderId");

-- CreateIndex
CREATE INDEX "provider_execution_events_orderId_idx" ON "provider_execution_events"("orderId");

-- AddForeignKey
ALTER TABLE "provider_execution_events" ADD CONSTRAINT "provider_execution_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
