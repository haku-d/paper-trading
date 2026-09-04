-- Persist shadow-mode rules-based analysis decisions once per user/symbol/bar/version.
CREATE TABLE "trading_engine_analyses" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT,
    "symbol" TEXT NOT NULL,
    "strategyVersion" TEXT NOT NULL,
    "barTime" TIMESTAMP(3) NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "quoteUpdatedAt" TIMESTAMP(3),
    "recommendation" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "qualityPassed" BOOLEAN NOT NULL,
    "qualityReasons" JSONB NOT NULL,
    "score" INTEGER,
    "analysis" JSONB NOT NULL,
    "inputSummary" JSONB NOT NULL,

    CONSTRAINT "trading_engine_analyses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trading_engine_analyses_userId_symbol_strategyVersion_barTime_key"
    ON "trading_engine_analyses"("userId", "symbol", "strategyVersion", "barTime");

CREATE INDEX "trading_engine_analyses_userId_symbol_generatedAt_idx"
    ON "trading_engine_analyses"("userId", "symbol", "generatedAt");

CREATE INDEX "trading_engine_analyses_accountId_symbol_generatedAt_idx"
    ON "trading_engine_analyses"("accountId", "symbol", "generatedAt");

ALTER TABLE "trading_engine_analyses"
    ADD CONSTRAINT "trading_engine_analyses_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "trading_engine_analyses"
    ADD CONSTRAINT "trading_engine_analyses_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
