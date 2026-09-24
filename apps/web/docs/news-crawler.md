# News Crawler Operations

## Overview

The news crawler runs through the existing scheduled task worker using the `system.news-crawl.tick` task type. It ingests provider headlines, normalizes and deduplicates articles, classifies sectors, maps related instruments, and stores enriched records for API/dashboard/trading-context use.

Current providers:

- Yahoo News / Yahoo Finance search JSON endpoint
- Trading Economics homepage headlines
- GuruFocus headline/listing pages
- Reuters headline/listing pages

The crawler intentionally stores headline-level metadata for scraped providers. It does not fetch or persist full article bodies in the MVP.

## Worker Entry Points

### One-shot news crawl

Use this command when you want to run the news crawler directly:

```bash
pnpm --filter web news:crawl
```

This runs one crawl immediately and exits. It does not require the broader execution-plane worker to be running. The command forces the crawler itself on for that one run, but provider-level flags still apply.

### Scheduled execution-plane worker

The existing worker command starts the broader execution-plane worker:

```bash
pnpm --filter web worker
```

That process is not news-crawler-only. It starts the scheduled task scheduler and reconciles both account execution tasks and the news crawler task at startup. The news crawler then runs through the `system.news-crawl.tick` scheduled task handler only when the recurring task is enabled and claimable.

The recurring task singleton key is:

```text
system:news-crawler:tick
```

The scheduled task type is:

```text
system.news-crawl.tick
```

Because the current `ScheduledTask` schema requires `userId`, the news crawler task resolves a system user in this order:

1. `NEWS_CRAWLER_SYSTEM_USER_ID`
2. First existing user by `createdAt`
3. If no user exists, task reconciliation is skipped and a warning is logged

## Environment Variables

### Core Crawler

```env
NEWS_CRAWLER_ENABLED=false
NEWS_CRAWLER_SYSTEM_USER_ID=
NEWS_CRAWLER_INTERVAL_MS=900000
NEWS_CRAWLER_LIMIT_PER_PROVIDER=50
NEWS_CRAWLER_TIMEOUT_MS=10000
NEWS_CRAWLER_USER_AGENT=paper-trading-news-crawler/1.0
```

| Variable | Purpose | Default |
|---|---|---:|
| `NEWS_CRAWLER_ENABLED` | Enables the recurring scheduled task | `false` |
| `NEWS_CRAWLER_SYSTEM_USER_ID` | Optional user id used for the system scheduled task | first user |
| `NEWS_CRAWLER_INTERVAL_MS` | Recurring crawl interval | `900000` |
| `NEWS_CRAWLER_LIMIT_PER_PROVIDER` | Per-query item limit passed to providers | `50` |
| `NEWS_CRAWLER_TIMEOUT_MS` | Provider fetch timeout | `10000` |
| `NEWS_CRAWLER_USER_AGENT` | User agent sent to providers | `paper-trading-news-crawler/1.0` |

### Yahoo

```env
NEWS_PROVIDER_YAHOO_ENABLED=true
YAHOO_NEWS_SOURCE=api
```

Yahoo uses the Yahoo Finance search JSON endpoint. RSS/feed fallback is not implemented yet.

### Trading Economics

```env
NEWS_PROVIDER_TRADING_ECONOMICS_ENABLED=true
TRADING_ECONOMICS_HOMEPAGE_URL=https://tradingeconomics.com
```

Trading Economics uses conservative homepage headline crawling. It does not require an API key.

### GuruFocus

```env
NEWS_PROVIDER_GURUFOCUS_ENABLED=false
GURUFOCUS_NEWS_URL=
GURUFOCUS_AUTH_COOKIE=
```

GuruFocus is disabled unless `NEWS_PROVIDER_GURUFOCUS_ENABLED=true` and `GURUFOCUS_NEWS_URL` is configured.

`GURUFOCUS_AUTH_COOKIE` is optional and should be treated as a secret. Do not commit it.

### Reuters

```env
NEWS_PROVIDER_REUTERS_ENABLED=false
REUTERS_NEWS_URL=
REUTERS_AUTH_COOKIE=
```

Reuters is disabled unless `NEWS_PROVIDER_REUTERS_ENABLED=true` and `REUTERS_NEWS_URL` is configured.

`REUTERS_AUTH_COOKIE` is optional and should be treated as a secret. Do not commit it.

Before enabling Reuters scraping, confirm the subscription terms permit automated headline access for this use.

## Provider Compliance Rules

1. Prefer official APIs, RSS, or documented feeds when available.
2. Scrape only pages the configured account/subscription is allowed to access and automate under the applicable terms.
3. Do not bypass paywalls, bot protections, login controls, or rate limits.
4. Do not store full copyrighted article bodies unless licensed.
5. Keep Reuters disabled by default unless subscription-backed access is configured and permitted.
6. Keep GuruFocus disabled by default unless permitted scraping access is confirmed.
7. Use conservative crawl intervals and request limits.
8. Use a clear user agent.
9. Isolate provider failures.
10. Store raw headline metadata for debugging, not full article text unless permitted.
11. Avoid auto-trading directly from raw news.

## Observability

Each provider/topic/query batch logs a structured summary:

```text
[NewsCrawler] Batch {
  provider,
  topic,
  query,
  fetched,
  inserted,
  duplicates,
  failed,
  durationMs
}
```

Each tick logs a final summary:

```text
[NewsCrawler] Tick complete {
  providers,
  fetched,
  inserted,
  duplicates,
  failed
}
```

Provider health is stored on `NewsProvider`:

- `lastRunAt`
- `lastError`

Provider status is exposed at:

```text
GET /api/news/status
```

## API Routes

```text
GET /api/news
GET /api/news/instruments/[symbol]
GET /api/news/status
```

Example:

```text
/api/news?sector=ai&symbol=NVDA&provider=yahoo&limit=25&minRelevance=0.5
```

## Validation Commands

Run the news test suite:

```bash
pnpm --filter web test -- lib/news
```

Run scheduler integration tests:

```bash
pnpm --filter web test -- lib/scheduler/__tests__/news-task-registry.test.ts
```

Run API route tests:

```bash
pnpm --filter web test -- app/api/news/__tests__/route.test.ts
```

Run TypeScript validation:

```bash
pnpm --filter web type-check
```

## Known Limitations

- Yahoo RSS/feed fallback is not implemented yet.
- Trading Economics, GuruFocus, and Reuters HTML structures may change without notice.
- Scraped providers may return login, challenge, or blocked pages; provider adapters fail closed in those cases.
- The crawler currently records provider-level `lastRunAt`/`lastError`, not historical run records.
- No `NewsCrawlRun` table exists yet. Add one later if detailed operational history is needed.
