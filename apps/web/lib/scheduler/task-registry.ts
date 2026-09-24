import { recordSnapshots } from "@/lib/trading/equity-snapshotter";
import { syncLiveAccount } from "@/lib/trading/live-account-syncer";
import { runOrderMonitorTick } from "@/lib/trading/order-monitor";
import { runWatchlistScannerTick } from "@/worker/watchlist-scanner";
import { runNewsCrawlerTick } from "@/worker/news-crawler";
import { isScheduledTaskType, type ScheduledTaskRecord, type ScheduledTaskType } from "./task-types";

export type ScheduledTaskHandler = (task: ScheduledTaskRecord) => Promise<void>;

function requireAccountTask(task: ScheduledTaskRecord): { userId: string; accountId: string } {
  if (!task.accountId) {
    throw new Error(`Task ${task.id} (${task.type}) requires accountId`);
  }
  return { userId: task.userId, accountId: task.accountId };
}

function payloadFlag(payload: unknown, key: string): boolean | undefined {
  if (!payload || typeof payload !== "object" || !(key in payload)) return undefined;
  return Boolean((payload as Record<string, unknown>)[key]);
}

export const taskHandlers: Record<ScheduledTaskType, ScheduledTaskHandler> = {
  "account.order-monitor.tick": async (task) => {
    const { accountId } = requireAccountTask(task);
    await runOrderMonitorTick({ accountId });
  },
  "account.equity-snapshot.tick": async (task) => {
    const { accountId } = requireAccountTask(task);
    await recordSnapshots({ accountId });
  },
  "account.live-account-sync.tick": async (task) => {
    const { userId, accountId } = requireAccountTask(task);
    await syncLiveAccount({ userId, accountId });
  },
  "account.watchlist-scan.tick": async (task) => {
    const { userId, accountId } = requireAccountTask(task);
    await runWatchlistScannerTick({
      userId,
      accountId,
      autonomousPaperEngine: payloadFlag(task.payload, "autonomousPaperEngine") ?? false,
    });
  },
  "account.autonomous-paper-engine.tick": async (task) => {
    const { userId, accountId } = requireAccountTask(task);
    await runWatchlistScannerTick({
      userId,
      accountId,
      autonomousPaperEngine: true,
    });
  },
  "system.news-crawl.tick": async (task) => {
    await runNewsCrawlerTick({ payload: task.payload });
  },
};

export async function runScheduledTaskHandler(task: ScheduledTaskRecord): Promise<void> {
  if (!isScheduledTaskType(task.type)) {
    throw new Error(`Unknown scheduled task type: ${task.type}`);
  }

  await taskHandlers[task.type](task);
}
