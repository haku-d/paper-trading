import { crawlNews } from "@/lib/news/crawler";
import { resolveNewsCrawlerConfig } from "@/lib/news/config";

export async function runNewsCrawlerTick(input: { payload: unknown }): Promise<void> {
  const config = resolveNewsCrawlerConfig();

  if (input.payload && typeof input.payload === "object") {
    const payload = input.payload as Record<string, unknown>;
    if (typeof payload.limitPerProvider === "number" && payload.limitPerProvider > 0) {
      config.limitPerProvider = payload.limitPerProvider;
    }
  }

  const summary = await crawlNews(config);
  console.log("[NewsCrawler] Tick complete", summary);
}
