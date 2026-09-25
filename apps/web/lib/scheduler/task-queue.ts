import { prisma } from "@/lib/db";
import type { ScheduledTaskPayload, ScheduledTaskRecord, ScheduledTaskStatus, ScheduledTaskType } from "./task-types";

const DEFAULT_STALE_LOCK_MS = 5 * 60_000;
const DEFAULT_RETRY_BASE_MS = 60_000;
const DEFAULT_RETRY_MAX_MS = 15 * 60_000;

type ScheduledTaskDelegate = {
  create(args: unknown): Promise<ScheduledTaskRecord>;
  upsert(args: unknown): Promise<ScheduledTaskRecord>;
  findMany(args: unknown): Promise<ScheduledTaskRecord[]>;
  count(args: unknown): Promise<number>;
  update(args: unknown): Promise<ScheduledTaskRecord>;
  updateMany(args: unknown): Promise<{ count: number }>;
  groupBy(args: unknown): Promise<Array<{ status: string; _count: { _all: number } }>>;
};

function scheduledTaskDelegate(): ScheduledTaskDelegate {
  return (prisma as unknown as { scheduledTask: ScheduledTaskDelegate }).scheduledTask;
}

function addMs(date: Date, ms: number) {
  return new Date(date.getTime() + ms);
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return String(error);
}

export type EnqueueScheduledTaskInput = {
  type: ScheduledTaskType;
  userId: string;
  accountId?: string | null;
  payload?: ScheduledTaskPayload;
  runAt?: Date;
  intervalMs?: number | null;
  singletonKey?: string | null;
  enabled?: boolean;
  maxAttempts?: number;
};

export async function enqueueScheduledTask(input: EnqueueScheduledTaskInput): Promise<ScheduledTaskRecord> {
  const runAt = input.runAt ?? new Date();
  return scheduledTaskDelegate().create({
    data: {
      type: input.type,
      userId: input.userId,
      accountId: input.accountId ?? null,
      payload: input.payload ?? undefined,
      runAt,
      nextRunAt: input.intervalMs ? runAt : null,
      intervalMs: input.intervalMs ?? null,
      singletonKey: input.singletonKey ?? null,
      enabled: input.enabled ?? true,
      maxAttempts: input.maxAttempts ?? 3,
    },
  });
}

export async function ensureRecurringTask(input: EnqueueScheduledTaskInput & {
  intervalMs: number;
  singletonKey: string;
}): Promise<ScheduledTaskRecord> {
  const runAt = input.runAt ?? new Date();
  return scheduledTaskDelegate().upsert({
    where: { singletonKey: input.singletonKey },
    create: {
      type: input.type,
      userId: input.userId,
      accountId: input.accountId ?? null,
      payload: input.payload ?? undefined,
      runAt,
      nextRunAt: runAt,
      intervalMs: input.intervalMs,
      singletonKey: input.singletonKey,
      enabled: input.enabled ?? true,
      maxAttempts: input.maxAttempts ?? 3,
    },
    update: {
      type: input.type,
      userId: input.userId,
      accountId: input.accountId ?? null,
      payload: input.payload ?? undefined,
      intervalMs: input.intervalMs,
      enabled: input.enabled ?? true,
      maxAttempts: input.maxAttempts ?? 3,
      status: "scheduled",
      lastError: null,
      lockedAt: null,
      lockedBy: null,
      runAt,
      nextRunAt: runAt,
    },
  });
}

export async function setAccountTasksEnabled(input: {
  userId: string;
  accountId: string;
  enabled: boolean;
  types?: ScheduledTaskType[];
}): Promise<number> {
  const result = await scheduledTaskDelegate().updateMany({
    where: {
      userId: input.userId,
      accountId: input.accountId,
      ...(input.types ? { type: { in: input.types } } : {}),
    },
    data: {
      enabled: input.enabled,
      ...(input.enabled ? { status: "scheduled", lastError: null } : {}),
      lockedAt: null,
      lockedBy: null,
    },
  });
  return result.count;
}

export async function claimDueTasks(input: {
  workerId: string;
  limit: number;
  now?: Date;
  staleLockMs?: number;
}): Promise<ScheduledTaskRecord[]> {
  const now = input.now ?? new Date();
  const staleBefore = addMs(now, -(input.staleLockMs ?? DEFAULT_STALE_LOCK_MS));
  const candidates = await scheduledTaskDelegate().findMany({
    where: {
      enabled: true,
      runAt: { lte: now },
      OR: [
        { status: "scheduled" },
        { status: "running", lockedAt: { lt: staleBefore } },
      ],
    },
    orderBy: [{ runAt: "asc" }, { createdAt: "asc" }],
    take: input.limit,
  });

  const claimed: ScheduledTaskRecord[] = [];
  for (const task of candidates) {
    const result = await scheduledTaskDelegate().updateMany({
      where: {
        id: task.id,
        enabled: true,
        runAt: { lte: now },
        OR: [
          { status: "scheduled" },
          { status: "running", lockedAt: { lt: staleBefore } },
        ],
      },
      data: {
        status: "running",
        lockedAt: now,
        lockedBy: input.workerId,
        attempts: { increment: 1 },
      },
    });

    if (result.count === 0) continue;

    claimed.push({
      ...task,
      status: "running",
      lockedAt: now,
      lockedBy: input.workerId,
      attempts: task.attempts + 1,
    });
  }

  return claimed;
}

export async function completeTask(
  task: ScheduledTaskRecord,
  now = new Date(),
  nextRunAtOverride?: Date,
): Promise<ScheduledTaskRecord> {
  if (task.intervalMs && task.intervalMs > 0) {
    const nextRunAt = nextRunAtOverride ?? addMs(now, task.intervalMs);
    return scheduledTaskDelegate().update({
      where: { id: task.id },
      data: {
        status: "scheduled",
        runAt: nextRunAt,
        nextRunAt,
        lastRunAt: now,
        lastError: null,
        lockedAt: null,
        lockedBy: null,
        attempts: 0,
      },
    });
  }

  return scheduledTaskDelegate().update({
    where: { id: task.id },
    data: {
      status: "completed",
      lastRunAt: now,
      lastError: null,
      lockedAt: null,
      lockedBy: null,
    },
  });
}

export async function failTask(task: ScheduledTaskRecord, error: unknown, now = new Date()): Promise<ScheduledTaskRecord> {
  const message = errorMessage(error);
  if (task.attempts < task.maxAttempts) {
    const retryDelayMs = Math.min(DEFAULT_RETRY_BASE_MS * 2 ** Math.max(task.attempts - 1, 0), DEFAULT_RETRY_MAX_MS);
    const nextRunAt = addMs(now, retryDelayMs);
    return scheduledTaskDelegate().update({
      where: { id: task.id },
      data: {
        status: "scheduled",
        runAt: nextRunAt,
        nextRunAt,
        lastError: message,
        lockedAt: null,
        lockedBy: null,
      },
    });
  }

  return scheduledTaskDelegate().update({
    where: { id: task.id },
    data: {
      status: "failed",
      lastError: message,
      lockedAt: null,
      lockedBy: null,
    },
  });
}

export async function getAccountSchedulerStatus(input: {
  userId: string;
  accountId: string;
}): Promise<ScheduledTaskRecord[]> {
  return scheduledTaskDelegate().findMany({
    where: {
      userId: input.userId,
      accountId: input.accountId,
    },
    orderBy: [{ type: "asc" }],
  });
}

export async function getSchedulerStatus(): Promise<{
  byStatus: Record<ScheduledTaskStatus | string, number>;
  dueTasks: number;
  runningTasks: number;
}> {
  const now = new Date();
  const [groups, dueTasks, runningTasks] = await Promise.all([
    scheduledTaskDelegate().groupBy({
      by: ["status"],
      _count: { _all: true },
    }),
    scheduledTaskDelegate().count({
      where: { enabled: true, status: "scheduled", runAt: { lte: now } },
    }),
    scheduledTaskDelegate().count({
      where: { enabled: true, status: "running" },
    }),
  ]);

  return {
    byStatus: Object.fromEntries(groups.map((group) => [group.status, group._count._all])),
    dueTasks,
    runningTasks,
  };
}
