import { prisma } from "@/lib/db";
import { resolveNewsCrawlerConfig } from "@/lib/news/config";
import { ensureRecurringTask } from "./task-queue";

const NEWS_CRAWLER_TASK_TYPE = "system.news-crawl.tick" as const;
const NEWS_CRAWLER_SINGLETON_KEY = "system:news-crawler:tick";

type UserDelegate = {
  findFirst(args: unknown): Promise<{ id: string } | null>;
};

function userDelegate(): UserDelegate {
  return (prisma as unknown as { user: UserDelegate }).user;
}

async function resolveSystemUserId(input?: { systemUserId?: string | null }): Promise<string | null> {
  if (input?.systemUserId) return input.systemUserId;
  if (process.env.NEWS_CRAWLER_SYSTEM_USER_ID) return process.env.NEWS_CRAWLER_SYSTEM_USER_ID;

  const user = await userDelegate().findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return user?.id ?? null;
}

export async function ensureNewsCrawlerTask(input: {
  runAt?: Date;
  intervalMs?: number;
  enabled?: boolean;
  systemUserId?: string | null;
} = {}) {
  const config = resolveNewsCrawlerConfig();
  const userId = await resolveSystemUserId(input);
  if (!userId) {
    console.warn("[NewsCrawler] Skipping task reconciliation; no system user is available");
    return null;
  }

  return ensureRecurringTask({
    type: NEWS_CRAWLER_TASK_TYPE,
    userId,
    accountId: null,
    intervalMs: input.intervalMs ?? config.intervalMs,
    singletonKey: NEWS_CRAWLER_SINGLETON_KEY,
    payload: null,
    runAt: input.runAt,
    enabled: input.enabled ?? config.enabled,
  });
}
