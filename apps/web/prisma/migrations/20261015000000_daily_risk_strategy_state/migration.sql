ALTER TABLE "daily_risk_states"
ADD COLUMN "stoppedSymbols" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
