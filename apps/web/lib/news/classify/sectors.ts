import { NEWS_TOPIC_KEYS, type NewsTopicKey } from "@/lib/news/config";
import type { NormalizedNewsArticle } from "@/lib/news/normalize";

const SECTOR_KEYWORDS: Record<NewsTopicKey, string[]> = {
  oil: ["oil", "crude", "brent", "wti", "opec", "refinery", "gasoline", "diesel", "shale", "exxon", "chevron"],
  gold: ["gold", "bullion", "precious metals", "gold futures", "gold miners", "safe haven", "inflation hedge", "gld", "gdx", "newmont", "barrick"],
  ai: ["ai", "artificial intelligence", "generative ai", "llm", "large language model", "gpu", "openai", "copilot", "gemini", "deepmind", "nvidia ai", "apple intelligence"],
  semiconductor: ["semiconductor", "chip", "chips", "foundry", "wafer", "fab", "memory", "dram", "nand", "hbm", "tsmc", "micron", "amd", "intel", "broadcom"],
  technologyServices: ["technology services", "software", "saas", "cloud computing", "it services", "enterprise software", "microsoft", "alphabet", "meta", "salesforce", "servicenow"],
};

export type SectorClassification = {
  sectors: NewsTopicKey[];
  scores: Record<NewsTopicKey, number>;
};

function countKeywordMatches(text: string, keyword: string): number {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = text.match(new RegExp(`\\b${escaped}\\b`, "gi"));
  return matches?.length ?? 0;
}

export function classifyNewsSectors(article: Pick<NormalizedNewsArticle, "title" | "summary" | "bodySnippet" | "sourceName">): SectorClassification {
  const title = article.title.toLowerCase();
  const body = [article.summary, article.bodySnippet, article.sourceName].filter(Boolean).join(" ").toLowerCase();
  const scores = Object.fromEntries(NEWS_TOPIC_KEYS.map((key) => [key, 0])) as Record<NewsTopicKey, number>;

  for (const sector of NEWS_TOPIC_KEYS) {
    for (const keyword of SECTOR_KEYWORDS[sector]) {
      scores[sector] += countKeywordMatches(title, keyword) * 2;
      scores[sector] += countKeywordMatches(body, keyword);
    }
  }

  return {
    sectors: NEWS_TOPIC_KEYS.filter((sector) => scores[sector] >= 2),
    scores,
  };
}
