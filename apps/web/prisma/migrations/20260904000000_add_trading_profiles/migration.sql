-- CreateEnum
CREATE TYPE "TradingProfileStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateTable
CREATE TABLE "TradingProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "activeVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradingProfileVersion" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "TradingProfileStatus" NOT NULL DEFAULT 'DRAFT',
    "schemaVersion" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "createdBy" TEXT,
    "activatedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TradingProfileVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TradingProfile_activeVersionId_key" ON "TradingProfile"("activeVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "TradingProfile_accountId_name_key" ON "TradingProfile"("accountId", "name");

-- CreateIndex
CREATE INDEX "TradingProfile_userId_idx" ON "TradingProfile"("userId");

-- CreateIndex
CREATE INDEX "TradingProfile_accountId_idx" ON "TradingProfile"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "TradingProfileVersion_profileId_version_key" ON "TradingProfileVersion"("profileId", "version");

-- CreateIndex
CREATE INDEX "TradingProfileVersion_profileId_status_idx" ON "TradingProfileVersion"("profileId", "status");

-- CreateIndex
CREATE INDEX "TradingProfileVersion_status_idx" ON "TradingProfileVersion"("status");

-- AddForeignKey
ALTER TABLE "TradingProfile" ADD CONSTRAINT "TradingProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingProfile" ADD CONSTRAINT "TradingProfile_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingProfile" ADD CONSTRAINT "TradingProfile_activeVersionId_fkey" FOREIGN KEY ("activeVersionId") REFERENCES "TradingProfileVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingProfileVersion" ADD CONSTRAINT "TradingProfileVersion_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "TradingProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
