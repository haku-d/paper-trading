import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading/equity-snapshotter", () => ({
  recordSnapshots: vi.fn(),
}));
vi.mock("@/lib/trading/live-account-syncer", () => ({
  syncLiveAccount: vi.fn(),
}));
vi.mock("@/lib/trading/order-monitor", () => ({
  runOrderMonitorTick: vi.fn(),
}));
vi.mock("@/worker/watchlist-scanner", () => ({
  runWatchlistScannerTick: vi.fn(),
}));
vi.mock("@/worker/news-crawler", () => ({
  runNewsCrawlerTick: vi.fn(),
}));

import { runNewsCrawlerTick } from "@/worker/news-crawler";
import { runScheduledTaskHandler } from "@/lib/scheduler/task-registry";
import { isScheduledTaskType, type ScheduledTaskRecord } from "@/lib/scheduler/task-types";

const runNewsCrawlerTickMock = vi.mocked(runNewsCrawlerTick);

function makeTask(overrides: Partial<ScheduledTaskRecord> = {}): ScheduledTaskRecord {
  return {
    id: "task-1",
    type: "system.news-crawl.tick",
    status: "scheduled",
    enabled: true,
    userId: "user-1",
    accountId: null,
    payload: { limitPerProvider: 5 },
    runAt: new Date("2026-09-24T12:00:00.000Z"),
    intervalMs: 900_000,
    lockedAt: null,
    lockedBy: null,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    lastRunAt: null,
    nextRunAt: null,
    singletonKey: "system:news-crawler:tick",
    createdAt: new Date("2026-09-24T12:00:00.000Z"),
    updatedAt: new Date("2026-09-24T12:00:00.000Z"),
    ...overrides,
  };
}

describe("news scheduled task registry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runNewsCrawlerTickMock.mockResolvedValue(undefined);
  });

  it("recognizes the news crawler system task type", () => {
    expect(isScheduledTaskType("system.news-crawl.tick")).toBe(true);
  });

  it("dispatches system.news-crawl.tick to the news crawler worker", async () => {
    const task = makeTask();

    await runScheduledTaskHandler(task);

    expect(runNewsCrawlerTickMock).toHaveBeenCalledWith({ payload: { limitPerProvider: 5 } });
  });

  it("rejects unknown task types", async () => {
    await expect(runScheduledTaskHandler(makeTask({ type: "unknown.task" })))
      .rejects.toThrow("Unknown scheduled task type: unknown.task");
  });
});
