import { recordSnapshots } from "@/lib/trading/equity-snapshotter";
import { syncLiveAccount } from "@/lib/trading/live-account-syncer";
import { runOrderMonitorTick } from "@/lib/trading/order-monitor";
import { getNextWeekdayTimeInZone, getNextXtseMarketOpen, getXtseSession } from "@/lib/trading-engine/xtse-calendar";
import { runWatchlistScannerTick } from "@/worker/watchlist-scanner";
import { runNewsCrawlerTick } from "@/worker/news-crawler";
import { isScheduledTaskType, type ScheduledTaskRecord, type ScheduledTaskType } from "./task-types";

export type ScheduledTaskHandlerResult = { nextRunAt?: Date } | void;
export type ScheduledTaskHandler = (task: ScheduledTaskRecord) => Promise<ScheduledTaskHandlerResult>;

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

function payloadString(payload: unknown, key: string): string | undefined {
  if (!payload || typeof payload !== "object" || !(key in payload)) return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function parseTimeOfDay(value: string | undefined): { hour: number; minute: number } {
  const match = value?.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return { hour: 7, minute: 30 };
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function deferScannerUntilMarketOpen(payload?: unknown): ScheduledTaskHandlerResult | null {
  const now = new Date();
  const marketSession = getXtseSession(now);
  if (marketSession.isOpen) return null;

  const schedule = parseTimeOfDay(payloadString(payload, "autonomousPaperStartTime"));
  const scheduleTimezone = payloadString(payload, "autonomousPaperStartTimezone") ?? "America/Toronto";
  const nextRunAt = marketSession.status === "SCHEDULED" && marketSession.openAt && now < marketSession.openAt
    ? getNextXtseMarketOpen(now)
    : getNextWeekdayTimeInZone(schedule.hour, schedule.minute, scheduleTimezone, now);
  console.log("[WatchlistScanner] Market is closed; deferring scheduled scan", {
    sessionDate: marketSession.sessionDate,
    status: marketSession.status,
    reason: marketSession.reason,
    nextRunAt: nextRunAt.toISOString(),
  });
  return { nextRunAt };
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
    const deferral = deferScannerUntilMarketOpen(task.payload);
    if (deferral) return deferral;

    await runWatchlistScannerTick({
      userId,
      accountId,
      autonomousPaperEngine: payloadFlag(task.payload, "autonomousPaperEngine") ?? false,
    });
  },
  "account.autonomous-paper-engine.tick": async (task) => {
    const { userId, accountId } = requireAccountTask(task);
    const deferral = deferScannerUntilMarketOpen(task.payload);
    if (deferral) return deferral;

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

export async function runScheduledTaskHandler(task: ScheduledTaskRecord): Promise<ScheduledTaskHandlerResult> {
  if (!isScheduledTaskType(task.type)) {
    throw new Error(`Unknown scheduled task type: ${task.type}`);
  }

  return taskHandlers[task.type](task);
}
