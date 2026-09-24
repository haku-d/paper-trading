import { classifyNewsSectors } from "./classify/sectors";
import { mapNewsInstruments } from "./classify/instruments";
import { scoreNewsRelevance } from "./classify/relevance";
import { NEWS_TOPICS, type NewsCrawlerConfig, type NewsTopicKey } from "./config";
import { normalizeRawNewsItem } from "./normalize";
import { ensureNewsProvider, markNewsProviderRun, persistNewsArticle, readNewsProviderCursor, updateNewsProviderCursor } from "./persistence";
import { getEnabledNewsProviderAdapters } from "./providers/registry";

export type NewsCrawlSummary = {
  providers: number;
  fetched: number;
  inserted: number;
  duplicates: number;
  failed: number;
};

function emptySummary(): NewsCrawlSummary {
  return {
    providers: 0,
    fetched: 0,
    inserted: 0,
    duplicates: 0,
    failed: 0,
  };
}

function cursorKey(topic: string, query: string): string {
  return `topic:${topic}:query:${query}`;
}

function logNewsCrawlBatch(input: {
  provider: string;
  topic: string;
  query: string;
  fetched: number;
  inserted: number;
  duplicates: number;
  failed: number;
  durationMs: number;
}): void {
  console.log("[NewsCrawler] Batch", input);
}

export async function crawlNews(config: NewsCrawlerConfig): Promise<NewsCrawlSummary> {
  const summary = emptySummary();

  if (!config.enabled) {
    return summary;
  }

  const adapters = getEnabledNewsProviderAdapters(config);
  summary.providers = adapters.length;

  for (const adapter of adapters) {
    const provider = await ensureNewsProvider({
      key: adapter.key,
      name: adapter.name,
      enabled: true,
    });

    try {
      for (const [topic, topicConfig] of Object.entries(NEWS_TOPICS)) {
        for (const query of topicConfig.queries) {
          const startedAt = Date.now();
          const batch = {
            fetched: 0,
            inserted: 0,
            duplicates: 0,
            failed: 0,
          };
          const topicKey = topic as NewsTopicKey;
          const key = cursorKey(topic, query);
          const cursor = await readNewsProviderCursor({ providerId: provider.id, cursorKey: key });
          const result = await adapter.fetchLatest({
            topic: topicKey,
            query,
            cursor,
            limit: config.limitPerProvider,
            timeoutMs: config.timeoutMs,
            userAgent: config.userAgent,
          });

          batch.fetched = result.items.length;
          summary.fetched += result.items.length;

          for (const item of result.items) {
            const article = normalizeRawNewsItem(item);
            if (!article) {
              batch.failed += 1;
              continue;
            }

            const classification = classifyNewsSectors(article);
            const instruments = mapNewsInstruments({ article, sectors: classification.sectors });
            const relevanceScore = scoreNewsRelevance({
              providerKey: article.providerKey,
              sectors: classification.sectors,
              instruments,
              publishedAt: article.publishedAt,
            });

            const persisted = await persistNewsArticle({
              provider,
              article,
              sectors: classification.sectors,
              topics: [topicKey],
              instruments,
              relevanceScore,
            });

            if (persisted.inserted) {
              batch.inserted += 1;
              summary.inserted += 1;
            } else {
              batch.duplicates += 1;
              summary.duplicates += 1;
            }
          }

          if (result.nextCursor !== undefined) {
            await updateNewsProviderCursor({
              providerId: provider.id,
              cursorKey: key,
              cursorValue: result.nextCursor,
            });
          }

          logNewsCrawlBatch({
            provider: adapter.key,
            topic,
            query,
            ...batch,
            durationMs: Date.now() - startedAt,
          });
        }
      }

      await markNewsProviderRun({ providerId: provider.id });
    } catch (error) {
      summary.failed += 1;
      await markNewsProviderRun({
        providerId: provider.id,
        lastError: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return summary;
}
