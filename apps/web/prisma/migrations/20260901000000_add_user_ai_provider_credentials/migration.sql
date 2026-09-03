-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('OPENAI');

-- CreateTable
CREATE TABLE "user_ai_provider_credentials" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "AiProvider" NOT NULL,
    "encryptedApiKey" TEXT NOT NULL,
    "model" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "lastValidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_ai_provider_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_ai_provider_credentials_userId_provider_key" ON "user_ai_provider_credentials"("userId", "provider");

-- CreateIndex
CREATE INDEX "user_ai_provider_credentials_userId_idx" ON "user_ai_provider_credentials"("userId");

-- AddForeignKey
ALTER TABLE "user_ai_provider_credentials" ADD CONSTRAINT "user_ai_provider_credentials_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
