import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    scheduledTask: {
      create: vi.fn(),
      upsert: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      groupBy: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import {
  claimDueTasks,
  completeTask,
  ensureRecurringTask,
  failTask,
} from "../task-queue";
import type { ScheduledTaskRecord } from "../task-types";

const prismaMock = prisma as unknown as {
  scheduledTask: {
    create: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    groupBy: ReturnType<typeof vi.fn>;
  };
};

function makeTask(overrides: Partial<ScheduledTaskRecord> = {}): ScheduledTaskRecord {
  const now = new Date("2026-09-18T14:00:00.000Z");
  return {
    id: "task-1",
    type: "account.order-monitor.tick",
    status: "scheduled",
    enabled: true,
    userId: "user-1",
    accountId: "acct-1",
    payload: null,
    runAt: now,
    intervalMs: 5_000,
    lockedAt: null,
    lockedBy: null,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    lastRunAt: null,
    nextRunAt: now,
    singletonKey: "system:user:user-1:account:acct-1:account.order-monitor.tick",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("task queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("upserts recurring tasks by singleton key", async () => {
    const task = makeTask();
    prismaMock.scheduledTask.upsert.mockResolvedValue(task);

    await ensureRecurringTask({
      type: "account.order-monitor.tick",
      userId: "user-1",
      accountId: "acct-1",
      intervalMs: 5_000,
      singletonKey: task.singletonKey!,
      runAt: task.runAt,
    });

    expect(prismaMock.scheduledTask.upsert).toHaveBeenCalledWith({
      where: { singletonKey: task.singletonKey },
      create: expect.objectContaining({
        type: "account.order-monitor.tick",
        userId: "user-1",
        accountId: "acct-1",
        intervalMs: 5_000,
      }),
      update: expect.objectContaining({
        status: "scheduled",
        enabled: true,
        lockedAt: null,
        lockedBy: null,
      }),
    });
  });

  it("claims due scheduled tasks with a worker lock", async () => {
    const now = new Date("2026-09-18T14:00:00.000Z");
    const task = makeTask({ attempts: 1 });
    prismaMock.scheduledTask.findMany.mockResolvedValue([task]);
    prismaMock.scheduledTask.updateMany.mockResolvedValue({ count: 1 });

    const claimed = await claimDueTasks({ workerId: "worker-1", limit: 5, now });

    expect(prismaMock.scheduledTask.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 5,
      where: expect.objectContaining({
        enabled: true,
        runAt: { lte: now },
      }),
    }));
    expect(prismaMock.scheduledTask.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: task.id }),
      data: expect.objectContaining({
        status: "running",
        lockedAt: now,
        lockedBy: "worker-1",
        attempts: { increment: 1 },
      }),
    }));
    expect(claimed).toEqual([
      expect.objectContaining({
        id: task.id,
        status: "running",
        lockedBy: "worker-1",
        attempts: 2,
      }),
    ]);
  });

  it("reschedules recurring tasks on completion", async () => {
    const now = new Date("2026-09-18T14:00:00.000Z");
    const task = makeTask({ intervalMs: 5_000, attempts: 2 });
    prismaMock.scheduledTask.update.mockResolvedValue(task);

    await completeTask(task, now);

    expect(prismaMock.scheduledTask.update).toHaveBeenCalledWith({
      where: { id: task.id },
      data: expect.objectContaining({
        status: "scheduled",
        runAt: new Date("2026-09-18T14:00:05.000Z"),
        nextRunAt: new Date("2026-09-18T14:00:05.000Z"),
        lastRunAt: now,
        attempts: 0,
        lockedAt: null,
        lockedBy: null,
      }),
    });
  });

  it("uses an explicit next run override on completion", async () => {
    const now = new Date("2026-09-18T21:00:00.000Z");
    const nextRunAt = new Date("2026-09-21T13:30:00.000Z");
    const task = makeTask({ intervalMs: 60_000, attempts: 1 });
    prismaMock.scheduledTask.update.mockResolvedValue(task);

    await completeTask(task, now, nextRunAt);

    expect(prismaMock.scheduledTask.update).toHaveBeenCalledWith({
      where: { id: task.id },
      data: expect.objectContaining({
        status: "scheduled",
        runAt: nextRunAt,
        nextRunAt,
        lastRunAt: now,
        attempts: 0,
      }),
    });
  });

  it("marks tasks failed when max attempts is reached", async () => {
    const task = makeTask({ attempts: 3, maxAttempts: 3 });
    prismaMock.scheduledTask.update.mockResolvedValue(task);

    await failTask(task, new Error("boom"));

    expect(prismaMock.scheduledTask.update).toHaveBeenCalledWith({
      where: { id: task.id },
      data: expect.objectContaining({
        status: "failed",
        lastError: "boom",
        lockedAt: null,
        lockedBy: null,
      }),
    });
  });
});
