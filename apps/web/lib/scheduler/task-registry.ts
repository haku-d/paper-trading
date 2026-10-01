import { recordSnapshots } from "@/lib/trading/equity-snapshotter";
import { syncLiveAccount } from "@/lib/trading/live-account-syncer";
import { runOrderMonitorTick } from "@/lib/trading/order-monitor";
import { generateAndJournalDailyEngineReport } from "@/lib/trading-engine/daily-engine-report";
import { getNextWeekdayTimeInZone, getNextXtseMarketOpen, getXtseSession, type XtseSession } from "@/lib/trading-engine/xtse-calendar";
import { runWatchlistScannerTick } from "@/worker/watchlist-scanner";
import { runNewsCrawlerTick } from "@/worker/news-crawler";
import { ACCOUNT_SCHEDULED_TASK_TYPES, isScheduledTaskType, type AccountScheduledTaskType, type ScheduledTaskRecord, type ScheduledTaskType } from "./task-types";

export type ScheduledTaskHandlerResult = { nextRunAt?: Date } | void;
export type ScheduledTaskHandler = (task: ScheduledTaskRecord) => Promise<ScheduledTaskHandlerResult>;

export const TASK_HANDLER_META = {
  "account.order-monitor.tick": {
    label: "Order Monitor",
    description: "Monitors open orders and detects fills, cancellations, and rejections",
  },
  "account.equity-snapshot.tick": {
    label: "Equity Snapshots",
    description: "Records periodic account equity and position snapshots",
  },
  "account.live-account-sync.tick": {
    label: "Live Account Sync",
    description: "Syncs live account balances and positions from SnapTrade",
  },
  "account.watchlist-scan.tick": {
    label: "Watchlist Scanner",
    description: "Scans watchlists and generates trade signals",
  },
  "account.autonomous-paper-engine.tick": {
    label: "Autonomous Paper Engine",
    description: "Runs the autonomous paper trading engine with daily journal reports",
  },
} as const satisfies Record<AccountScheduledTaskType, { label: string; description: string }>;

export type AccountTaskType = AccountScheduledTaskType;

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

async function generatePostCloseReport(input: {
  autonomousPaperEngine: boolean;
  userId: string;
  accountId: string;
  now: Date;
  marketSession: XtseSession;
}): Promise<void> {
  if (
    !input.autonomousPaperEngine ||
    input.marketSession.isOpen ||
    !input.marketSession.isMarketDay ||
    !input.marketSession.closeAt ||
    input.now.getTime() < input.marketSession.closeAt.getTime()
  ) return;

  await generateAndJournalDailyEngineReport({
    userId: input.userId,
    accountId: input.accountId,
    session: input.marketSession,
    now: input.now,
  });
}

function deferScannerUntilMarketOpen(payload: unknown, now: Date, marketSession: XtseSession): ScheduledTaskHandlerResult | null {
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
    const autonomousPaperEngine = payloadFlag(task.payload, "autonomousPaperEngine") ?? false;
    const now = new Date();
    const marketSession = getXtseSession(now);
    await generatePostCloseReport({ autonomousPaperEngine, userId, accountId, now, marketSession });
    const deferral = deferScannerUntilMarketOpen(task.payload, now, marketSession);
    if (deferral) return deferral;

    await runWatchlistScannerTick({ userId, accountId, autonomousPaperEngine });
  },
  "account.autonomous-paper-engine.tick": async (task) => {
    const { userId, accountId } = requireAccountTask(task);
    const now = new Date();
    const marketSession = getXtseSession(now);
    await generatePostCloseReport({ autonomousPaperEngine: true, userId, accountId, now, marketSession });
    const deferral = deferScannerUntilMarketOpen(task.payload, now, marketSession);
    if (deferral) return deferral;

    await runWatchlistScannerTick({ userId, accountId, autonomousPaperEngine: true });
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
