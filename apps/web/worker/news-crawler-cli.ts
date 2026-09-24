import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { crawlNews } from "@/lib/news/crawler";
import { resolveNewsCrawlerConfig } from "@/lib/news/config";

function loadEnvFile(path: string): void {
  if (existsSync(path) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(path);
  }
}

loadEnvFile(resolve(process.cwd(), ".env"));
loadEnvFile(resolve(process.cwd(), ".env.local"));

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
