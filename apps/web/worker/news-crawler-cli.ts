import { crawlNews } from "@/lib/news/crawler";
import { resolveNewsCrawlerConfig } from "@/lib/news/config";
import { loadWorkerEnv } from "./env";

loadWorkerEnv();

async function main() {
  const config = resolveNewsCrawlerConfig();

  // This command is an explicit one-shot crawler run, so run even when the
  // recurring scheduled task is disabled. Provider-level flags still apply.
  config.enabled = true;

  console.log("[NewsCrawlerCLI] Starting one-shot crawl", {
    limitPerProvider: config.limitPerProvider,
    timeoutMs: config.timeoutMs,
    providers: {
      yahoo: config.yahoo.enabled,
      tradingEconomics: config.tradingEconomics.enabled,
      guruFocus: config.guruFocus.enabled && Boolean(config.guruFocus.newsUrl),
      reuters: config.reuters.enabled && Boolean(config.reuters.newsUrl),
    },
  });

  const summary = await crawlNews(config);
  console.log("[NewsCrawlerCLI] Complete", summary);
}

main().catch((error) => {
  console.error("[NewsCrawlerCLI] Fatal error:", error);
  process.exitCode = 1;
});
