# Todo: News Crawler Worker

## Phase 0: Confirm Provider Access

- [ ] Evaluate Yahoo API options for news; use API first if a reliable permitted endpoint/package is selected.
- [x] Use Trading Economics public homepage headlines for MVP; no API key is available.
- [x] Use GuruFocus scraping for headline/listing pages, subject to access rights, robots rules, and site terms.
- [x] Use Reuters scraping with the user's subscription access, subject to subscription terms and secure auth configuration.
- [ ] Decide whether broad commodity stories should map only to ETFs or also to major equities.
- [ ] Decide initial article retention policy.

## Phase 1: Data Model

- [x] Add `NewsProvider` model to `apps/web/prisma/schema.prisma`.
- [x] Add `NewsProviderCursor` model.
- [x] Add `NewsArticle` model.
- [x] Add `NewsArticleInstrument` model.
- [x] Add indexes for provider, publish time, discovery time, sectors, symbol, and relevance.
- [x] Create Prisma migration for news crawler models.
- [x] Run Prisma generate. Blocked locally by Windows `EPERM` file lock on Prisma query engine DLL.
- [x] Validate Prisma schema locally with `pnpm prisma validate`.

## Phase 2: Core News Module Structure

- [x] Create `apps/web/lib/news/config.ts`.
- [x] Create `apps/web/lib/news/crawler.ts`.
- [x] Create `apps/web/lib/news/normalize.ts`.
- [x] Create `apps/web/lib/news/dedupe.ts`.
- [x] Create `apps/web/lib/news/persistence.ts`.
- [x] Create `apps/web/lib/news/providers/types.ts`.
- [x] Create `apps/web/lib/news/providers/registry.ts`.
- [x] Create `apps/web/lib/news/classify/sectors.ts`.
- [x] Create `apps/web/lib/news/classify/instruments.ts`.
- [x] Create `apps/web/lib/news/classify/relevance.ts`.

## Phase 3: Configuration

- [x] Add parser for `NEWS_CRAWLER_ENABLED`.
- [x] Add parser for `NEWS_CRAWLER_INTERVAL_MS`.
- [x] Add parser for `NEWS_CRAWLER_LIMIT_PER_PROVIDER`.
- [x] Add parser for `NEWS_CRAWLER_TIMEOUT_MS`.
- [x] Add parser for `NEWS_CRAWLER_USER_AGENT`.
- [x] Add parser for `NEWS_PROVIDER_YAHOO_ENABLED`.
- [x] Add parser for `NEWS_PROVIDER_TRADING_ECONOMICS_ENABLED`.
- [x] Add parser for `NEWS_PROVIDER_GURUFOCUS_ENABLED`.
- [x] Add parser for `NEWS_PROVIDER_REUTERS_ENABLED`.
- [x] Add parser for `YAHOO_NEWS_SOURCE`.
- [x] Add parser for `TRADING_ECONOMICS_HOMEPAGE_URL`.
- [x] Add parser for `GURUFOCUS_NEWS_URL`.
- [x] Add parser for `GURUFOCUS_AUTH_COOKIE`.
- [x] Add parser for `REUTERS_NEWS_URL`.
- [x] Add parser for `REUTERS_AUTH_COOKIE`.
- [x] Default Yahoo to enabled only after selecting a permitted API or feed source.
- [x] Default Trading Economics to conservative homepage headline crawling; default GuruFocus and Reuters to disabled unless scraping targets and access configuration are provided.

## Phase 4: Topic Query Configuration

- [x] Define stable topic keys: `oil`, `gold`, `ai`, `semiconductor`.
- [x] Add oil query list.
- [x] Add gold query list.
- [x] Add AI query list.
- [x] Add semiconductor query list.
- [x] Export `NewsTopicKey` type.
- [ ] Add tests proving topic keys remain stable.

## Phase 5: Normalization

- [x] Define `RawNewsItem` type.
- [x] Define `NormalizedNewsArticle` type.
- [x] Implement title trimming and validation.
- [x] Implement URL normalization.
- [x] Strip common tracking query params from URLs.
- [x] Preserve canonical URL when provider supplies it.
- [x] Normalize optional summary/snippet fields.
- [x] Normalize `publishedAt` dates.
- [x] Default language to `en`.
- [x] Reject items without valid title or URL.
- [x] Preserve provider raw metadata.
- [x] Add unit tests for valid normalization.
- [x] Add unit tests for invalid/missing title.
- [x] Add unit tests for invalid/missing URL.
- [x] Add unit tests for tracking-param stripping.

## Phase 6: Deduplication

- [x] Implement stable article hash generation.
- [x] Prefer canonical URL in hash when available.
- [x] Fall back to normalized URL, title, source, and publish date bucket.
- [x] Implement exact duplicate lookup by `hash`.
- [x] Add helper for normalized title tokens.
- [x] Add near-duplicate similarity helper if needed for Phase 2.
- [x] Add unit tests for identical canonical URLs.
- [x] Add unit tests for URLs differing only by tracking params.
- [x] Add unit tests for same title/source/date bucket.
- [x] Add unit tests for non-duplicate articles.

## Phase 7: Sector Classification

- [x] Implement oil keyword scoring.
- [x] Implement gold keyword scoring.
- [x] Implement AI keyword scoring.
- [x] Implement semiconductor keyword scoring.
- [x] Weight title matches more heavily than summary/snippet matches.
- [x] Return sector scores for debugging.
- [x] Allow multiple sectors per article.
- [x] Define minimum threshold for sector inclusion.
- [x] Add tests for oil headlines.
- [x] Add tests for gold headlines.
- [x] Add tests for AI headlines.
- [x] Add tests for semiconductor headlines.
- [x] Add tests for combined AI + semiconductor headlines.
- [x] Add tests for unrelated headlines returning no sector.

## Phase 8: Instrument Mapping

- [x] Define initial instrument alias list.
- [x] Add AI/semiconductor instruments: `NVDA`, `MU`, `GOOGL`, `AAPL`, `MSFT`, `AMD`, `TSM`, `INTC`, `AVGO`, `META`, `AMZN`.
- [x] Add oil/energy instruments: `XOM`, `CVX`, `COP`, `SLB`, `OXY`, `USO`, `XLE`.
- [x] Add gold instruments: `GLD`, `GDX`, `NEM`, `GOLD`, `AEM`, `FNV` if desired.
- [x] Match provider-supplied symbols when available.
- [x] Match explicit ticker mentions like `$NVDA`.
- [x] Match exchange-qualified tickers like `NASDAQ:NVDA`.
- [x] Match company names.
- [x] Match aliases.
- [x] Add default ETF mapping for broad oil articles.
- [x] Add default ETF mapping for broad gold articles.
- [x] Assign confidence scores by match type.
- [x] Persist `matchReason` values.
- [x] Add tests for Nvidia/NVDA mapping.
- [x] Add tests for Micron/MU mapping.
- [x] Add tests for Google/GOOGL mapping.
- [x] Add tests for Apple/AAPL mapping.
- [x] Add tests for oil default ETF mapping.
- [x] Add tests for gold default ETF mapping.
- [x] Add tests for avoiding false positives, especially common words like `apple` when context is not market-related.

## Phase 9: Relevance Scoring

- [x] Define provider weight table.
- [x] Add title sector match boost.
- [x] Add max instrument confidence contribution.
- [x] Add recency boost.
- [x] Clamp relevance score between `0` and `1`.
- [x] Add tests for high-relevance company-specific article.
- [x] Add tests for lower-relevance broad commodity article.
- [x] Add tests for stale article scoring lower than fresh article.

## Phase 10: Persistence

- [x] Implement `ensureNewsProvider` helper.
- [x] Implement cursor read helper.
- [x] Implement cursor update helper.
- [x] Implement article insert transaction.
- [x] Insert `NewsArticle` with normalized/enriched fields.
- [x] Insert `NewsArticleInstrument` rows.
- [x] Skip exact duplicate hashes.
- [x] Update `NewsProvider.lastRunAt` on successful provider run.
- [x] Update `NewsProvider.lastError` on provider failure.
- [x] Ensure one provider failure does not abort other providers.
- [x] Add tests for article insert.
- [x] Add tests for duplicate skip.
- [x] Add tests for instrument insert.
- [x] Add tests for provider error recording.

## Phase 11: Provider Registry

- [x] Define `NewsProviderAdapter` interface.
- [x] Implement provider registry that returns enabled adapters.
- [x] Make provider enablement driven by parsed config.
- [x] Ensure missing provider URLs/auth config disable scraping providers that require them.
- [x] Add tests for registry enablement behavior.

## Phase 12: Yahoo Provider MVP

- [x] Implement `apps/web/lib/news/providers/yahoo.ts`.
- [x] Evaluate Yahoo API options for news access.
- [x] Select API first if it is reliable and permitted for this use.
- [ ] Keep RSS/feed parsing as fallback if API access is not suitable.
- [x] Fetch per topic query or symbol depending on selected source.
- [x] Parse API JSON or feed response.
- [x] Map provider items to `RawNewsItem`.
- [x] Preserve provider symbols/tickers when available.
- [x] Respect timeout.
- [x] Use configured user agent if supported by fetch path.
- [x] Add conservative per-run limit.
- [x] Add mocked API/feed response tests.
- [ ] Add local one-off smoke test command or script if useful.

## Phase 13: Crawler Orchestration

- [x] Implement `crawlNews` in `apps/web/lib/news/crawler.ts`.
- [x] Load enabled providers.
- [x] Loop provider/topic/query combinations.
- [x] Load provider cursor before fetch.
- [x] Fetch provider items.
- [x] Normalize fetched items.
- [x] Deduplicate items.
- [x] Classify sectors.
- [x] Map instruments.
- [x] Score relevance.
- [x] Persist results.
- [x] Update cursor after successful batch.
- [x] Log provider/topic summary.
- [x] Return crawl summary for tests and worker logs.

## Phase 14: Scheduler Integration

- [x] Extend scheduled task types with `system.news-crawl.tick`.
- [x] Ensure `isScheduledTaskType` recognizes system task types.
- [x] Ensure account task helpers still only accept account task types.
- [x] Create `apps/web/worker/news-crawler.ts`.
- [x] Implement `runNewsCrawlerTick`.
- [x] Register handler in `apps/web/lib/scheduler/task-registry.ts`.
- [x] Ensure handler does not require `accountId`.
- [x] Add `apps/web/lib/scheduler/news-tasks.ts`.
- [x] Implement `ensureNewsCrawlerTask`.
- [x] Add singleton key `system:news-crawler:tick`.
- [x] Decide and implement bootstrap/reconcile point for the recurring news task.
- [x] Add scheduler/task-registry tests.

## Phase 15: API Routes

- [x] Add `GET /api/news` route.
- [x] Support `sector` filter.
- [x] Support `symbol` filter.
- [x] Support `provider` filter.
- [x] Support `since` filter.
- [x] Support `limit` filter with safe maximum.
- [x] Support `minRelevance` filter.
- [x] Include instruments in response.
- [x] Add `GET /api/news/instruments/[symbol]` route.
- [x] Add `GET /api/news/status` route.
- [x] Validate query params.
- [x] Add route tests if existing API test patterns are available.

## Phase 16: Trading Economics Provider

- [x] Implement `apps/web/lib/news/providers/trading-economics.ts`.
- [x] Fetch `TRADING_ECONOMICS_HOMEPAGE_URL`, defaulting to `https://tradingeconomics.com`.
- [x] Use a conservative timeout and request interval.
- [x] Parse visible homepage headline cards and links from HTML.
- [x] Map each parsed headline to `RawNewsItem`.
- [x] Set `sourceName` to `Trading Economics`.
- [x] Use discovered time when no published timestamp is visible.
- [x] Store headline URL but do not crawl full article bodies in MVP.
- [x] Run parsed headlines through shared sector classification.
- [x] Run parsed headlines through shared instrument mapping.
- [x] Treat exact URL/title matches as duplicates.
- [x] Add mocked homepage HTML parser tests.
- [x] Add test coverage for changed homepage markup returning zero items safely.
- [ ] Add optional bounded live smoke test gated by `NEWS_PROVIDER_TRADING_ECONOMICS_ENABLED=true`.

## Phase 17: GuruFocus Provider

- [x] Implement `apps/web/lib/news/providers/gurufocus.ts`.
- [x] Configure `GURUFOCUS_NEWS_URL` for the target headline/listing page.
- [x] Support optional `GURUFOCUS_AUTH_COOKIE` without hardcoding secrets.
- [x] Fetch headline/listing page with conservative timeout and interval.
- [x] Detect login/challenge/blocked pages and fail closed.
- [x] Parse visible headline cards, links, snippets, symbols, and timestamps when available.
- [x] Prefer visible provider symbols when available.
- [x] Map parsed headline metadata to `RawNewsItem`.
- [x] Do not fetch or store full article bodies in MVP.
- [x] Add mocked HTML parser tests.
- [x] Add tests for login/challenge page detection.
- [x] Keep disabled by default until target URL and access method are configured.

## Phase 18: Reuters Provider

- [ ] Confirm the user's Reuters subscription terms allow automated headline scraping for this use.
- [x] Implement `apps/web/lib/news/providers/reuters.ts`.
- [x] Configure `REUTERS_NEWS_URL` for the target topic/search/listing page.
- [x] Support optional `REUTERS_AUTH_COOKIE` without hardcoding secrets.
- [x] Fetch Reuters listing page with conservative timeout and interval.
- [x] Detect login/challenge/rate-limit/forbidden responses and fail closed.
- [x] Parse visible headline cards, links, snippets, topics, and timestamps when available.
- [x] Map parsed headline metadata to `RawNewsItem`.
- [x] Do not fetch or store full article bodies in MVP unless terms explicitly allow it.
- [x] Add cursor/dedupe support based on URL/title/timestamp.
- [x] Add mocked HTML parser tests.
- [x] Add tests for expired subscription/session behavior.
- [x] Keep disabled by default until subscription-backed access configuration is provided.

## Phase 19: Observability and Operations

- [x] Add structured log summary per provider/topic batch.
- [x] Include fetched count.
- [x] Include inserted count.
- [x] Include duplicate count.
- [x] Include failed count.
- [x] Include duration.
- [x] Store `lastRunAt` on provider.
- [x] Store `lastError` on provider.
- [x] Expose provider status via `/api/news/status`.
- [x] Document environment variables.
- [x] Document provider compliance assumptions.

## Phase 20: Optional UI Integration

- [ ] Create `apps/web/app/news/page.tsx`.
- [ ] Create news feed component.
- [ ] Create sector filter.
- [ ] Create instrument filter.
- [ ] Create provider filter.
- [ ] Add instrument-specific news panel if useful.
- [ ] Add watchlist/position filter in a later pass.

## Phase 21: Trading Engine Context Integration

- [ ] Add read-only recent-news lookup by symbol.
- [ ] Add read-only recent-news lookup by sector.
- [ ] Add news context to watchlist scanner or trading-engine analysis records.
- [ ] Treat news as context/risk modifier only, not direct trade trigger.
- [ ] Add tests ensuring missing/stale news does not approve trades.

## Phase 22: Validation Commands

- [ ] Run `pnpm --filter web test`.
- [ ] Run `pnpm --filter web type-check`.
- [ ] Run a bounded one-off crawler smoke test with Yahoo enabled.
- [ ] Verify duplicate articles are not inserted twice.
- [ ] Verify `/api/news` returns persisted articles.
- [ ] Verify `/api/news/status` returns provider health.

## MVP Completion Checklist

- [ ] `system.news-crawl.tick` exists and runs through the existing worker scheduler.
- [ ] Yahoo provider fetches targeted topic news.
- [ ] Articles are normalized.
- [ ] Exact duplicates are skipped.
- [ ] Articles are classified into oil, gold, AI, and/or semiconductor sectors.
- [ ] Articles are mapped to instruments with confidence scores.
- [ ] Article and instrument mappings are persisted.
- [ ] `/api/news` supports sector and symbol filtering.
- [ ] `/api/news/status` exposes provider health.
- [ ] Unit tests cover normalization, dedupe, classification, mapping, and scoring.
- [ ] Type-check passes.
