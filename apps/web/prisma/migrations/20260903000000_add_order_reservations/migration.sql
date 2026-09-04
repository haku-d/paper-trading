-- Add reservation ledgers for sandbox buying power and share availability.
ALTER TABLE "Account" ADD COLUMN "reservedCash" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "Position" ADD COLUMN "reservedQty" DECIMAL(18,8) NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "reservedCash" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "reservedQty" DECIMAL(18,8) NOT NULL DEFAULT 0;
