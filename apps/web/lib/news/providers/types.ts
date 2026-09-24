import type { NewsProviderKey, NewsTopicKey } from "@/lib/news/config";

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
  publishedAt?: Date | string;
  symbols?: string[];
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
