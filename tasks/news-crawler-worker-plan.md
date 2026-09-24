# Implementation Plan: News Crawler Worker

## 1. Overview

Build a provider-based news crawler worker for the paper-trading platform. The worker will ingest market news from configured providers, normalize each article into a common schema, deduplicate overlapping stories, classify each article into major market sectors, map articles to related instruments, and persist the enriched results for downstream use by dashboards, watchlists, alerts, and trading-engine context.

Initial target providers:

- Yahoo News / Yahoo Finance news feeds
- Trading Economics
- GuruFocus
- Reuters

Initial focus sectors:

- Oil
- Gold
- AI
- Semiconductor

Initial instrument examples:

- AI / semiconductor: `NVDA`, `MU`, `GOOGL`, `AAPL`, `MSFT`, `AMD`, `TSM`, `INTC`, `AVGO`, `META`, `AMZN`
- Oil / energy: `XOM`, `CVX`, `COP`, `SLB`, `OXY`, `USO`, `XLE`
- Gold / precious metals: `GLD`, `GDX`, `NEM`, `GOLD`, `AEM`, `FNV`

The MVP should be deterministic and conservative: classify and map news using transparent rules first, persist confidence scores and match reasons, and avoid using raw headlines as direct autonomous trade triggers until the classifier has been validated.

## 2. Current Codebase Context

The repository already has a suitable worker and scheduler foundation:

- Worker entry point: `apps/web/worker/index.ts`
- Task scheduler loop: `apps/web/worker/task-scheduler.ts`
- Task registry: `apps/web/lib/scheduler/task-registry.ts`
- Task types: `apps/web/lib/scheduler/task-types.ts`
- Recurring task queue backed by Prisma/PostgreSQL: `apps/web/lib/scheduler/task-queue.ts`
- Prisma schema: `apps/web/prisma/schema.prisma`
- Existing worker script: `pnpm --filter web worker`

The news crawler should plug into the existing scheduled task system instead of introducing a separate queue or runtime for the first release.

## 3. Goals

1. Periodically crawl enabled news providers.
2. Fetch targeted news for oil, gold, AI, and semiconductor topics.
3. Normalize provider-specific responses into one internal article format.
4. Deduplicate exact and near-duplicate articles.
5. Classify articles into one or more sectors.
6. Map articles to related instruments with confidence scores.
7. Persist raw provider metadata and enriched article records.
8. Expose articles through read APIs.
9. Make news available for future dashboard, alerting, and trading-engine context.
10. Keep provider access compliant with licensing, robots, and rate limits.

## 4. Non-Goals for MVP

The first release should not:

- Scrape paywalled or restricted pages.
- Auto-trade directly from news headlines.
- Require an LLM for classification.
- Build a full user-facing news terminal.
- Add Redis, Kafka, or another queue unless the existing PostgreSQL scheduler proves insufficient.
- Implement complex NLP entity resolution before deterministic keyword and alias matching is validated.
- Store full copyrighted article bodies unless the provider license explicitly allows it.

## 5. Architecture

```text
ScheduledTask: system.news-crawl.tick
  -> task-registry handler
  -> worker/news-crawler.ts
  -> lib/news/crawler.ts
  -> provider registry
  -> provider adapters
  -> normalize
  -> dedupe
  -> sector classifier
  -> instrument mapper
  -> relevance scorer
  -> persistence
  -> NewsArticle / NewsArticleInstrument
```

### 5.1 Control plane versus worker

Keep the Next.js app as the control plane:

- Provider status APIs
- News read APIs
- Future dashboard components
- Configuration visibility

Keep recurring crawling in the worker:

- Scheduled provider fetches
- Cursor advancement
- Deduplication
- Classification
- Persistence

### 5.2 Deterministic core, side-effecting shell

Pure modules should not read the database, network, clock, or environment directly:

- `normalize.ts`
- `dedupe.ts`
- `classify/sectors.ts`
- `classify/instruments.ts`
- `classify/relevance.ts`

Side-effecting modules own external dependencies:

- Provider adapters
- Persistence
- Scheduler handler
- Environment configuration
- Logging

This keeps classification testable and allows later replay/backtesting of news context.

## 6. Proposed File Layout

```text
apps/web/
  lib/
    news/
      config.ts
      crawler.ts
      normalize.ts
      dedupe.ts
      persistence.ts
      providers/
        types.ts
        registry.ts
        yahoo.ts
        trading-economics.ts
        gurufocus.ts
        reuters.ts
      classify/
        sectors.ts
        instruments.ts
        relevance.ts
      __tests__/
        normalize.test.ts
        dedupe.test.ts
        sectors.test.ts
        instruments.test.ts
        relevance.test.ts

  worker/
    news-crawler.ts

  app/
    api/
      news/
        route.ts
        status/
          route.ts
        instruments/
          [symbol]/
            route.ts

  prisma/
    migrations/
      <timestamp>_add_news_crawler_models/
        migration.sql
```

## 7. Scheduler Design

Add a system-level scheduled task type rather than an account-level task. News is shared market context and does not belong to a single account.

### 7.1 Task type

Update `apps/web/lib/scheduler/task-types.ts` to support:

```ts
"system.news-crawl.tick"
```

Recommended structure:

```ts
export const SYSTEM_SCHEDULED_TASK_TYPES = [
  "system.news-crawl.tick",
] as const;

export type SystemScheduledTaskType = typeof SYSTEM_SCHEDULED_TASK_TYPES[number];

export type ScheduledTaskType =
  | AccountScheduledTaskType
  | SystemScheduledTaskType;
```

Keep the existing account task types unchanged.

### 7.2 Task registry

Update `apps/web/lib/scheduler/task-registry.ts`:

```ts
taskHandlers["system.news-crawl.tick"] = async (task) => {
  await runNewsCrawlerTick({ payload: task.payload });
};
```

Unlike account tasks, this task should not require `accountId`.

### 7.3 Task scheduling helper

Add `apps/web/lib/scheduler/news-tasks.ts` with a helper such as:

```ts
export async function ensureNewsCrawlerTask(input?: {
  runAt?: Date;
  intervalMs?: number;
  enabled?: boolean;
})
```

Suggested singleton key:

```text
system:news-crawler:tick
```

Suggested default interval:

```ts
15 * 60_000
```

### 7.4 Bootstrap

Decide how the recurring task is created:

1. Seed task in `prisma/seed.ts`, or
2. Reconcile task at worker startup, or
3. Provide an admin/setup script.

Recommended MVP: create a small reconcile helper and call it from worker startup when `NEWS_CRAWLER_ENABLED=true`. This avoids relying on seed execution in every environment.

## 8. Prisma Data Model

Add four models.

### 8.1 `NewsProvider`

Tracks provider metadata and health.

```prisma
model NewsProvider {
  id        String   @id @default(cuid())
  key       String   @unique
  name      String
  enabled   Boolean  @default(true)
  baseUrl   String?
  lastRunAt DateTime?
  lastError String?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  articles NewsArticle[]
  cursors  NewsProviderCursor[]

  @@map("news_providers")
}
```

### 8.2 `NewsProviderCursor`

Stores incremental provider crawl state.

```prisma
model NewsProviderCursor {
  id          String   @id @default(cuid())
  providerId  String
  cursorKey   String
  cursorValue String?
  updatedAt   DateTime @updatedAt

  provider NewsProvider @relation(fields: [providerId], references: [id], onDelete: Cascade)

  @@unique([providerId, cursorKey])
  @@map("news_provider_cursors")
}
```

Example cursor keys:

- `latest`
- `query:ai`
- `query:semiconductor`
- `commodity:gold`
- `commodity:oil`

### 8.3 `NewsArticle`

Stores normalized and enriched articles.

```prisma
model NewsArticle {
  id             String   @id @default(cuid())
  providerId     String
  providerKey    String
  externalId     String?
  canonicalUrl   String?
  url            String
  title          String
  summary        String?  @db.Text
  bodySnippet    String?  @db.Text
  author         String?
  sourceName     String?
  imageUrl       String?
  language       String   @default("en")

  publishedAt    DateTime?
  discoveredAt   DateTime @default(now())

  hash           String   @unique
  duplicateOfId  String?

  sectors        String[] @default([])
  topics         String[] @default([])
  sentiment      String?
  relevanceScore Float    @default(0)

  raw            Json?

  provider       NewsProvider @relation(fields: [providerId], references: [id], onDelete: Cascade)
  instruments    NewsArticleInstrument[]

  @@index([publishedAt])
  @@index([discoveredAt])
  @@index([providerKey])
  @@index([sectors])
  @@index([relevanceScore])
  @@map("news_articles")
}
```

### 8.4 `NewsArticleInstrument`

Stores article-to-instrument mappings.

```prisma
model NewsArticleInstrument {
  id          String @id @default(cuid())
  articleId   String
  symbol      String
  name        String?
  assetType   String?
  exchange    String?
  confidence  Float  @default(0)
  matchReason String?

  article NewsArticle @relation(fields: [articleId], references: [id], onDelete: Cascade)

  @@unique([articleId, symbol])
  @@index([symbol])
  @@index([confidence])
  @@map("news_article_instruments")
}
```

### 8.5 Optional future models

Do not add these in MVP unless needed:

- `NewsTopic`
- `NewsAlert`
- `NewsSentimentScore`
- `NewsProviderRateLimitEvent`
- `NewsArticleEmbedding`

## 9. Provider Adapter Interface

Create `apps/web/lib/news/providers/types.ts`:

```ts
export type NewsProviderKey =
  | "yahoo"
  | "trading-economics"
  | "gurufocus"
  | "reuters";

export type RawNewsItem = {
  providerKey: NewsProviderKey;
  externalId?: string;
  url: string;
  canonicalUrl?: string;
  title: string;
  summary?: string;
  bodySnippet?: string;
  author?: string;
  sourceName?: string;
  imageUrl?: string;
  publishedAt?: Date;
  raw?: unknown;
};

export type NewsProviderFetchContext = {
  topic: NewsTopicKey;
  query: string;
  since?: Date;
  cursor?: string | null;
  limit: number;
  timeoutMs: number;
  userAgent: string;
};

export type NewsProviderFetchResult = {
  items: RawNewsItem[];
  nextCursor?: string | null;
};

export interface NewsProviderAdapter {
  key: NewsProviderKey;
  name: string;
  enabledByDefault: boolean;
  fetchLatest(context: NewsProviderFetchContext): Promise<NewsProviderFetchResult>;
}
```

Provider implementations should fail independently. One provider failure must not abort the full crawl.

## 10. Provider-Specific Plan

### 10.1 Yahoo

MVP provider.

Preferred source:

- Yahoo News / Yahoo Finance API if a reliable permitted endpoint or package is selected.
- Fallback: Yahoo Finance/news RSS or permitted search feeds.

Responsibilities:

- Evaluate Yahoo API options first for topic/company news.
- Fetch per topic query or symbol where the selected API supports it.
- Parse API JSON, RSS/XML, or feed response into `RawNewsItem`.
- Return title, link, summary, source, published time, provider symbols when available, and raw metadata.
- Use conservative rate limits.

Risks:

- Some Yahoo endpoints are unofficial or can change without notice.
- Feed availability may vary by region/query.
- Search result HTML scraping should be avoided unless terms allow it.

### 10.2 Trading Economics

MVP source:

- Public Trading Economics homepage headline cards.

Responsibilities:

- Fetch the Trading Economics homepage with a conservative request interval.
- Parse visible headline cards/links from the homepage response.
- Wrap each headline into the shared `RawNewsItem` format.
- Use the headline text, URL, source name, and discovered timestamp when a published timestamp is not available.
- Classify homepage headlines through the same sector and instrument pipeline as other providers.
- Treat the homepage as a broad provider: persist only headlines, summaries/snippets if visible in the homepage markup, links, and raw metadata required for debugging.
- Avoid fetching full article pages unless terms and robots rules permit it.

Risks:

- Homepage HTML can change without notice.
- Headlines may not include precise publish timestamps.
- Some links may point to pages with restricted terms; store the link and headline, but do not scrape article bodies in MVP.
- Crawling should stop or back off if Trading Economics blocks requests or returns errors.

### 10.3 GuruFocus

MVP source:

- Scraped GuruFocus headline/listing pages where permitted by access rights, robots rules, and site terms.

Responsibilities:

- Fetch configured GuruFocus news/listing pages with conservative intervals.
- Parse visible headline cards, links, symbols, snippets, and timestamps when available.
- Prefer provider-visible symbols when present.
- Wrap scraped headline metadata into `RawNewsItem`.
- Avoid fetching or storing full article bodies in MVP unless usage rights clearly allow it.

Risks:

- GuruFocus pages may include paid or restricted content.
- HTML structure can change without notice.
- Authenticated scraping may require session cookies or credentials stored securely outside code.
- Crawling should back off or disable the provider if requests are blocked or redirected to login/challenge pages.

### 10.4 Reuters

MVP source:

- Scraped Reuters headline/search/topic pages using the user's subscription access, if the subscription terms allow automated access for this use.

Responsibilities:

- Keep Reuters disabled by default until subscription access details are configured.
- Fetch configured Reuters topic/search pages with conservative intervals.
- Parse visible headline cards, links, source metadata, snippets, and timestamps when available.
- Wrap headline metadata into `RawNewsItem`.
- Avoid storing full article bodies in MVP unless the subscription terms explicitly allow it.
- Support authenticated access through secure runtime configuration, such as session cookies or a manually supplied auth header, without hardcoding secrets.

Risks:

- Reuters content is highly licensing-sensitive.
- Subscription access does not automatically permit automated scraping; verify terms before enabling.
- Session cookies can expire and must be handled as secrets.
- Crawling should back off or disable the provider if Reuters returns login pages, bot challenges, rate limits, or forbidden responses.

## 11. Topic and Query Configuration

Create `apps/web/lib/news/config.ts`.

```ts
export const NEWS_TOPICS = {
  oil: {
    label: "Oil",
    queries: [
      "oil prices",
      "crude oil",
      "WTI crude",
      "Brent crude",
      "OPEC",
      "energy stocks",
      "Exxon Chevron oil",
    ],
  },
  gold: {
    label: "Gold",
    queries: [
      "gold prices",
      "gold futures",
      "precious metals",
      "safe haven gold",
      "inflation gold",
      "GLD ETF",
    ],
  },
  ai: {
    label: "AI",
    queries: [
      "artificial intelligence stocks",
      "AI chips",
      "generative AI",
      "OpenAI Microsoft Nvidia",
      "Google AI",
      "Apple AI",
    ],
  },
  semiconductor: {
    label: "Semiconductor",
    queries: [
      "semiconductor stocks",
      "chip stocks",
      "memory chips",
      "foundry TSMC",
      "Micron Nvidia AMD Intel Broadcom",
    ],
  },
} as const;
```

Use stable topic keys:

```ts
export type NewsTopicKey = keyof typeof NEWS_TOPICS;
```

## 12. Instrument Mapping

Start with a static alias list in `classify/instruments.ts`.

### 12.1 Initial instrument universe

```ts
[
  {
    symbol: "NVDA",
    name: "NVIDIA",
    aliases: ["nvidia", "nvidia corp", "nvidia corporation"],
    sectors: ["ai", "semiconductor"],
  },
  {
    symbol: "MU",
    name: "Micron Technology",
    aliases: ["micron", "micron technology", "memory chip", "dram", "hbm"],
    sectors: ["semiconductor"],
  },
  {
    symbol: "GOOGL",
    name: "Alphabet",
    aliases: ["google", "alphabet", "gemini", "deepmind"],
    sectors: ["ai"],
  },
  {
    symbol: "AAPL",
    name: "Apple",
    aliases: ["apple", "apple intelligence", "iphone maker"],
    sectors: ["ai", "semiconductor"],
  },
  {
    symbol: "MSFT",
    name: "Microsoft",
    aliases: ["microsoft", "azure ai", "copilot", "openai partner"],
    sectors: ["ai"],
  },
  {
    symbol: "AMD",
    name: "Advanced Micro Devices",
    aliases: ["amd", "advanced micro devices", "instinct gpu", "radeon"],
    sectors: ["ai", "semiconductor"],
  },
  {
    symbol: "TSM",
    name: "Taiwan Semiconductor Manufacturing",
    aliases: ["tsmc", "taiwan semiconductor", "taiwan semi"],
    sectors: ["semiconductor"],
  },
  {
    symbol: "INTC",
    name: "Intel",
    aliases: ["intel", "intel corp", "intel foundry"],
    sectors: ["semiconductor"],
  },
  {
    symbol: "AVGO",
    name: "Broadcom",
    aliases: ["broadcom"],
    sectors: ["ai", "semiconductor"],
  },
  {
    symbol: "META",
    name: "Meta Platforms",
    aliases: ["meta", "facebook parent", "llama ai"],
    sectors: ["ai"],
  },
  {
    symbol: "AMZN",
    name: "Amazon",
    aliases: ["amazon", "aws", "amazon web services", "bedrock ai"],
    sectors: ["ai"],
  },
  {
    symbol: "XOM",
    name: "Exxon Mobil",
    aliases: ["exxon", "exxon mobil", "exxonmobil"],
    sectors: ["oil"],
  },
  {
    symbol: "CVX",
    name: "Chevron",
    aliases: ["chevron"],
    sectors: ["oil"],
  },
  {
    symbol: "COP",
    name: "ConocoPhillips",
    aliases: ["conocophillips", "conoco phillips"],
    sectors: ["oil"],
  },
  {
    symbol: "SLB",
    name: "Schlumberger",
    aliases: ["slb", "schlumberger"],
    sectors: ["oil"],
  },
  {
    symbol: "OXY",
    name: "Occidental Petroleum",
    aliases: ["occidental", "occidental petroleum"],
    sectors: ["oil"],
  },
  {
    symbol: "USO",
    name: "United States Oil Fund",
    aliases: ["uso", "oil etf", "united states oil fund"],
    sectors: ["oil"],
  },
  {
    symbol: "XLE",
    name: "Energy Select Sector SPDR Fund",
    aliases: ["xle", "energy etf", "energy select sector"],
    sectors: ["oil"],
  },
  {
    symbol: "GLD",
    name: "SPDR Gold Shares",
    aliases: ["gld", "gold etf", "spdr gold shares"],
    sectors: ["gold"],
  },
  {
    symbol: "GDX",
    name: "VanEck Gold Miners ETF",
    aliases: ["gdx", "gold miners", "gold miner etf"],
    sectors: ["gold"],
  },
  {
    symbol: "NEM",
    name: "Newmont",
    aliases: ["newmont"],
    sectors: ["gold"],
  },
  {
    symbol: "GOLD",
    name: "Barrick Gold",
    aliases: ["barrick", "barrick gold"],
    sectors: ["gold"],
  }
]
```

### 12.2 Match precedence

Map instruments in this order:

1. Provider-supplied symbols, if available.
2. Explicit ticker mentions like `$NVDA`, `NASDAQ:NVDA`, or `NYSE:XOM`.
3. Company name exact matches.
4. Alias matches.
5. Topic default ETFs for broad commodity stories.
6. Optional future LLM/entity resolver.

### 12.3 Confidence scores

| Match type | Confidence |
|---|---:|
| Provider supplied ticker | `0.98` |
| Explicit ticker mention | `0.95` |
| Company name exact match | `0.85` |
| Alias match | `0.75` |
| Topic default ETF | `0.45` |
| Weak sector association | `0.25` |

Persist `matchReason` so users and future trading logic can understand why an article was linked to an instrument.

## 13. Sector Classification

Create `apps/web/lib/news/classify/sectors.ts`.

Use deterministic keyword scoring.

### 13.1 Keyword groups

Oil:

```text
oil, crude, brent, wti, opec, refinery, gasoline, diesel, shale,
energy stocks, exxon, chevron, conocophillips, occidental, oilfield
```

Gold:

```text
gold, bullion, precious metals, gold futures, gold miners, safe haven,
inflation hedge, central bank gold, gld, gdx, newmont, barrick
```

AI:

```text
ai, artificial intelligence, generative ai, llm, large language model,
gpu, accelerator, openai, copilot, gemini, deepmind, data center ai,
nvidia ai, apple intelligence
```

Semiconductor:

```text
semiconductor, chip, chips, foundry, wafer, fab, memory, dram, nand,
hbm, tsmc, micron, amd, intel, broadcom, lithography, asml
```

### 13.2 Classification rules

- Classify against combined text: title + summary + snippet + source.
- Allow multiple sectors.
- Require at least one strong keyword or multiple weak keywords.
- Weight title matches higher than summary matches.
- Return sector scores for debugging and future tuning.

Example output:

```ts
{
  sectors: ["ai", "semiconductor"],
  scores: {
    ai: 6,
    semiconductor: 4,
    oil: 0,
    gold: 0,
  }
}
```

## 14. Deduplication

Create `apps/web/lib/news/dedupe.ts`.

### 14.1 Exact dedupe

Generate a stable hash from:

1. Canonical URL if available, else URL without tracking params.
2. Normalized title.
3. Published date bucket.
4. Source name.

Use SHA-256.

### 14.2 Near-duplicate detection

For articles with different URLs:

- Normalize title.
- Remove stop words.
- Compare token overlap/Jaccard similarity.
- Consider duplicates if similarity is above `0.88` and publish times are within 24 hours.

For MVP, exact dedupe can be implemented first. Near-duplicate detection can follow after the initial provider works.

### 14.3 Duplicate handling

Do not delete duplicate articles. Either:

- Skip exact duplicates on insert, or
- Store duplicate rows with `duplicateOfId` for traceability.

Recommended MVP:

- Skip exact hash duplicates.
- Add `duplicateOfId` support in the model for future near-duplicate retention.

## 15. Normalization

Create `apps/web/lib/news/normalize.ts`.

Responsibilities:

- Trim and validate title.
- Normalize URLs and strip tracking params.
- Resolve canonical URL where provider supplies it.
- Normalize date parsing.
- Remove unsafe control characters.
- Preserve provider raw metadata in `raw`.
- Reject records without a title or URL.

Normalized internal type:

```ts
type NormalizedNewsArticle = {
  providerKey: NewsProviderKey;
  externalId?: string;
  url: string;
  canonicalUrl?: string;
  title: string;
  summary?: string;
  bodySnippet?: string;
  author?: string;
  sourceName?: string;
  imageUrl?: string;
  language: string;
  publishedAt?: Date;
  hash: string;
  raw?: unknown;
};
```

## 16. Relevance Scoring

Create `apps/web/lib/news/classify/relevance.ts`.

MVP scoring can be simple:

```text
relevance = providerWeight
  + titleSectorMatchBoost
  + maxInstrumentConfidence
  + recencyBoost
```

Suggested provider weights:

| Provider | Weight |
|---|---:|
| Reuters | `0.30` |
| Trading Economics | `0.25` |
| Yahoo | `0.20` |
| GuruFocus | `0.20` |

Clamp final score between `0` and `1`.

This score is for ranking only. It should not be treated as a trading signal by itself.

## 17. Persistence Flow

Create `apps/web/lib/news/persistence.ts`.

For each fetched article:

1. Ensure `NewsProvider` row exists.
2. Normalize raw item.
3. Check existing article by `hash`.
4. If duplicate, skip or update provider metadata minimally.
5. Classify sectors.
6. Map instruments.
7. Score relevance.
8. Insert `NewsArticle`.
9. Insert `NewsArticleInstrument` rows.
10. Advance provider cursor only after successful provider batch processing.

Use transactions for article + instrument insert.

Provider failures should update `NewsProvider.lastError` without failing other providers.

## 18. Runtime Configuration

Add environment configuration in `apps/web/lib/news/config.ts`.

Suggested variables:

```env
NEWS_CRAWLER_ENABLED=true
NEWS_CRAWLER_INTERVAL_MS=900000
NEWS_CRAWLER_LIMIT_PER_PROVIDER=50
NEWS_CRAWLER_TIMEOUT_MS=10000
NEWS_CRAWLER_USER_AGENT=paper-trading-news-crawler/1.0

NEWS_PROVIDER_YAHOO_ENABLED=true
NEWS_PROVIDER_TRADING_ECONOMICS_ENABLED=true
NEWS_PROVIDER_GURUFOCUS_ENABLED=false
NEWS_PROVIDER_REUTERS_ENABLED=false

YAHOO_NEWS_SOURCE=api
TRADING_ECONOMICS_HOMEPAGE_URL=https://tradingeconomics.com
GURUFOCUS_NEWS_URL=
GURUFOCUS_AUTH_COOKIE=
REUTERS_NEWS_URL=
REUTERS_AUTH_COOKIE=
```

Provider defaults:

- Yahoo: enabled by default in local/dev after selecting a permitted API or feed source.
- Trading Economics: enabled only for conservative homepage headline crawling; no API key is required for the MVP.
- GuruFocus: disabled unless scraping target and permitted access method are configured.
- Reuters: disabled unless subscription-backed scraping access is configured and permitted by terms.

## 19. API Plan

### 19.1 `GET /api/news`

Filters:

- `sector`
- `symbol`
- `provider`
- `since`
- `limit`
- `minRelevance`

Example:

```text
/api/news?sector=ai&symbol=NVDA&limit=25
```

### 19.2 `GET /api/news/instruments/[symbol]`

Returns recent articles linked to one instrument.

Example:

```text
/api/news/instruments/NVDA?limit=20
```

### 19.3 `GET /api/news/status`

Returns provider health and latest crawl stats.

Example response:

```json
{
  "enabled": true,
  "providers": [
    {
      "key": "yahoo",
      "enabled": true,
      "lastRunAt": "2026-09-24T12:00:00.000Z",
      "lastError": null
    }
  ]
}
```

## 20. Testing Strategy

Use Vitest under `apps/web`.

### 20.1 Unit tests

Add tests for pure modules:

- `normalize.test.ts`
- `dedupe.test.ts`
- `sectors.test.ts`
- `instruments.test.ts`
- `relevance.test.ts`

Test examples:

```text
"Nvidia unveils new AI chip for data centers"
  -> sectors: ai, semiconductor
  -> instruments: NVDA
```

```text
"Micron gains as memory chip demand improves"
  -> sectors: semiconductor
  -> instruments: MU
```

```text
"Oil prices jump after OPEC production cuts"
  -> sectors: oil
  -> instruments: USO, optionally XOM/CVX at lower confidence
```

```text
"Gold climbs as investors seek safe haven"
  -> sectors: gold
  -> instruments: GLD
```

### 20.2 Provider tests

Mock provider responses. Do not hit live provider endpoints in unit tests.

### 20.3 Persistence tests

Test with mocked Prisma delegates or existing project test patterns:

- Insert new article.
- Skip exact duplicate hash.
- Insert article instrument rows.
- Record provider error without failing full crawl.

### 20.4 Scheduler tests

Add targeted tests for:

- `system.news-crawl.tick` is accepted as a scheduled task type.
- Registry invokes news crawler handler.
- System task does not require `accountId`.

## 21. Observability

Log one structured summary per provider/topic batch:

```ts
{
  provider: "yahoo",
  topic: "ai",
  query: "artificial intelligence stocks",
  fetched: 20,
  inserted: 8,
  duplicates: 12,
  failed: 0,
  durationMs: 1240
}
```

Track provider status in `NewsProvider`:

- `lastRunAt`
- `lastError`

Future improvement:

- Add `NewsCrawlRun` table if detailed crawl history is needed.

Do not add the run-history table in MVP unless debugging requires it.

## 22. Provider Compliance and Risk Controls

1. Prefer official APIs, RSS, or documented feeds when available.
2. Scrape only pages the configured account/subscription is allowed to access and automate under the applicable terms.
3. Do not bypass paywalls, bot protections, login controls, or rate limits.
4. Do not store full copyrighted bodies unless licensed.
5. Keep Reuters disabled by default unless subscription-backed access is configured and permitted.
6. Keep GuruFocus disabled by default unless permitted scraping access is confirmed.
7. Use conservative crawl intervals and request limits.
8. Use a clear user agent.
9. Isolate provider failures.
10. Store raw metadata for debugging, not full article text unless permitted.
11. Avoid auto-trading directly from raw news.

## 23. Rollout Phases

### Phase 1: Data Model and Pure Core

Deliverables:

- Prisma models and migration.
- Provider type definitions.
- Normalization module.
- Deduplication module.
- Sector classifier.
- Instrument mapper.
- Relevance scorer.
- Unit tests for deterministic behavior.

Validation:

```text
pnpm --filter web test -- lib/news
pnpm --filter web type-check
```

### Phase 2: Scheduler Integration

Deliverables:

- `system.news-crawl.tick` task type.
- News crawler worker handler.
- Task registry integration.
- Recurring task ensure/reconcile helper.
- Tests for task type and handler behavior.

Validation:

```text
pnpm --filter web test -- scheduler
pnpm --filter web type-check
```

### Phase 3: Yahoo MVP Provider

Deliverables:

- Yahoo provider adapter.
- Topic query execution.
- Feed parsing.
- Persistence integration.
- Provider status updates.

Validation:

```text
NEWS_PROVIDER_YAHOO_ENABLED=true pnpm --filter web worker
```

Use a bounded local run or one-off test harness instead of leaving a worker running indefinitely.

### Phase 4: News Read APIs

Deliverables:

- `GET /api/news`
- `GET /api/news/instruments/[symbol]`
- `GET /api/news/status`
- Query validation with Zod or existing API validation pattern.

Validation:

- API route unit tests if project patterns exist.
- Manual API call against seeded/mocked article records.

### Phase 5: Trading Economics Provider

Deliverables:

- Homepage headline crawler adapter.
- Conservative fetch interval and timeout handling.
- HTML parsing for visible homepage headline links/cards.
- Mapping of homepage headlines into `RawNewsItem` records.
- Classification through the shared oil, gold, AI, and semiconductor pipeline.
- No API-key requirement.

Validation:

- Mocked homepage HTML parser tests.
- Optional bounded live smoke test against the configured homepage URL.

### Phase 6: GuruFocus and Reuters Providers

Deliverables:

- Scraping adapters behind disabled-by-default flags.
- Configurable target URLs for GuruFocus and Reuters.
- Optional secure auth cookie/header configuration for authenticated pages.
- Headline/listing-page parsing only; no full article-body crawling in MVP.
- Tests using mocked HTML payloads.
- Documentation of required subscription, credential, and terms-of-use assumptions.

Validation:

- Mock tests.
- Live smoke tests only with confirmed permitted access.

### Phase 7: UI and Trading Context

Deliverables:

- News dashboard or compact widget.
- Instrument-specific news panel.
- Watchlist/position news filters.
- Read-only trading-engine context integration.

Validation:

- Component/API tests where applicable.
- Manual dashboard verification.

## 24. MVP Acceptance Criteria

The MVP is complete when:

1. A recurring `system.news-crawl.tick` task can run in the existing worker.
2. Yahoo provider fetches targeted news for oil, gold, AI, and semiconductor topics.
3. Articles are normalized and persisted in `NewsArticle`.
4. Exact duplicate articles are not inserted twice.
5. Articles are classified into sectors.
6. Articles are mapped to related instruments with confidence and match reason.
7. `/api/news` returns recent articles with sector and instrument filters.
8. `/api/news/status` returns provider health.
9. Unit tests cover normalization, dedupe, sector classification, and instrument mapping.
10. `pnpm --filter web type-check` passes.

## 25. Open Questions

1. Which official access method should be used for Reuters?
2. Which GuruFocus endpoint/feed is permitted under the user's subscription or intended usage?
3. Should news be global across all users, or should future user-specific provider credentials be supported?
4. Should broad commodity articles map only to ETFs (`USO`, `GLD`) or also major equities (`XOM`, `CVX`, `NEM`) by default?
5. Should news context be incorporated into the current watchlist scanner immediately, or only after dashboard validation?
6. What retention policy should apply to raw provider metadata and older article records?

## 26. Recommended First Milestone

Build the smallest useful vertical slice:

```text
Yahoo RSS/feed ingestion
  -> normalize
  -> exact dedupe
  -> classify sector
  -> map instruments
  -> persist
  -> expose through /api/news
```

This validates the architecture before adding providers with stricter licensing and API constraints.
