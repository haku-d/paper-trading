-- Phase 1 of Strategy v2 implementation.
-- Adds nullable columns to TradePlanRecord and TradeEpisode, plus a new RejectedTrigger
-- table for §27.2 journal records. Existing v1 rows continue to write successfully because
-- every new column is nullable or has a default.

-- 1. TradePlanRecord additions ------------------------------------------------
ALTER TABLE "trade_plan_records"
  ADD COLUMN "strategyVersionId" TEXT,
  ADD COLUMN "exitModel"         TEXT,
  ADD COLUMN "invalidationLevel" DECIMAL(18,4),
  ADD COLUMN "triggerLevel"      DECIMAL(18,4),
  ADD COLUMN "barStateConfig"    JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "regimeSnapshot"    JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "gapBand"           TEXT,
  ADD COLUMN "entryExpiryAt"     TIMESTAMP(3);

CREATE INDEX "trade_plan_records_strategyVersionId_idx"
  ON "trade_plan_records"("strategyVersionId");

-- 2. TradeEpisode additions ---------------------------------------------------
ALTER TABLE "trade_episodes"
  ADD COLUMN "entryBarIndex"    INTEGER,
  ADD COLUMN "mfeInR"           DECIMAL(10,4),
  ADD COLUMN "maeInR"           DECIMAL(10,4),
  ADD COLUMN "regimeAtEntry"    JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "gapBandAtEntry"   TEXT,
  ADD COLUMN "barStateMachine"  JSONB NOT NULL DEFAULT '{}';

-- 3. RejectedTrigger table -------------------------------------------------------
CREATE TABLE "rejected_triggers" (
  "id"                    TEXT NOT NULL,
  "accountId"             TEXT NOT NULL,
  "strategyVersionId"     TEXT NOT NULL,
  "profileVersionId"      TEXT NOT NULL,
  "symbol"                TEXT NOT NULL,
  "setup"                 TEXT NOT NULL,
  "triggerTime"           TIMESTAMP(3) NOT NULL,
  "barTime"               TIMESTAMP(3) NOT NULL,
  "candidateScore"        INTEGER,
  "reasonCodes"           TEXT[],
  "failedThresholds"      JSONB NOT NULL DEFAULT '{}',
  "outcome1RReached"      BOOLEAN,
  "outcome2RReached"      BOOLEAN,
  "outcome1RAchievedAt"   TIMESTAMP(3),
  "outcome2RAchievedAt"   TIMESTAMP(3),
  "outcomeFinalCloseR"    DECIMAL(10,4),
  "outcomeProfitFactor"   DECIMAL(10,4),
  "recordedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "rejected_triggers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "rejected_triggers_accountId_recordedAt_idx"
  ON "rejected_triggers"("accountId", "recordedAt");

CREATE INDEX "rejected_triggers_symbol_recordedAt_idx"
  ON "rejected_triggers"("symbol", "recordedAt");

CREATE INDEX "rejected_triggers_strategyVersionId_recordedAt_idx"
  ON "rejected_triggers"("strategyVersionId", "recordedAt");