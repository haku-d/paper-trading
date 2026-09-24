-- CreateTable
CREATE TABLE "news_providers" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "baseUrl" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "news_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "news_provider_cursors" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "cursorKey" TEXT NOT NULL,
    "cursorValue" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "news_provider_cursors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "news_articles" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "externalId" TEXT,
    "canonicalUrl" TEXT,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "bodySnippet" TEXT,
    "author" TEXT,
    "sourceName" TEXT,
    "imageUrl" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "publishedAt" TIMESTAMP(3),
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hash" TEXT NOT NULL,
    "duplicateOfId" TEXT,
    "sectors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sentiment" TEXT,
    "relevanceScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "raw" JSONB,

    CONSTRAINT "news_articles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "news_article_instruments" (
    "id" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "name" TEXT,
    "assetType" TEXT,
    "exchange" TEXT,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "matchReason" TEXT,

    CONSTRAINT "news_article_instruments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "news_providers_key_key" ON "news_providers"("key");

-- CreateIndex
CREATE UNIQUE INDEX "news_provider_cursors_providerId_cursorKey_key" ON "news_provider_cursors"("providerId", "cursorKey");

-- CreateIndex
CREATE UNIQUE INDEX "news_articles_hash_key" ON "news_articles"("hash");

-- CreateIndex
CREATE INDEX "news_articles_publishedAt_idx" ON "news_articles"("publishedAt");

-- CreateIndex
CREATE INDEX "news_articles_discoveredAt_idx" ON "news_articles"("discoveredAt");

-- CreateIndex
CREATE INDEX "news_articles_providerKey_idx" ON "news_articles"("providerKey");

-- CreateIndex
CREATE INDEX "news_articles_sectors_idx" ON "news_articles" USING GIN ("sectors");

-- CreateIndex
CREATE INDEX "news_articles_relevanceScore_idx" ON "news_articles"("relevanceScore");

-- CreateIndex
CREATE UNIQUE INDEX "news_article_instruments_articleId_symbol_key" ON "news_article_instruments"("articleId", "symbol");

-- CreateIndex
CREATE INDEX "news_article_instruments_symbol_idx" ON "news_article_instruments"("symbol");

-- CreateIndex
CREATE INDEX "news_article_instruments_confidence_idx" ON "news_article_instruments"("confidence");

-- AddForeignKey
ALTER TABLE "news_provider_cursors" ADD CONSTRAINT "news_provider_cursors_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "news_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "news_articles" ADD CONSTRAINT "news_articles_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "news_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "news_article_instruments" ADD CONSTRAINT "news_article_instruments_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "news_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
