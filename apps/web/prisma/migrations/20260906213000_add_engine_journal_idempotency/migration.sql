ALTER TABLE "engine_journal_entries"
  ADD COLUMN "idempotencyKey" TEXT;

UPDATE "engine_journal_entries"
SET "idempotencyKey" = "id"
WHERE "idempotencyKey" IS NULL;

ALTER TABLE "engine_journal_entries"
  ALTER COLUMN "idempotencyKey" SET NOT NULL;

CREATE UNIQUE INDEX "engine_journal_entries_idempotencyKey_key"
  ON "engine_journal_entries"("idempotencyKey");
