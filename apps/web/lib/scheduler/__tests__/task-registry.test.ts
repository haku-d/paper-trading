import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading/equity-snapshotter", () => ({ recordSnapshots: vi.fn() }));
vi.mock("@/lib/trading/live-account-syncer", () => ({ syncLiveAccount: vi.fn() }));
vi.mock("@/lib/trading/order-monitor", () => ({ runOrderMonitorTick: vi.fn() }));
vi.mock("@/worker/watchlist-scanner", () => ({ runWatchlistScannerTick: vi.fn() }));
vi.mock("@/worker/news-crawler", () => ({ runNewsCrawlerTick: vi.fn() }));
vi.mock("@/lib/trading-engine/daily-engine-report", () => ({ generateAndJournalDailyEngineReport: vi.fn() }));
vi.mock("@/lib/trading-engine/xtse-calendar", () => ({
  getXtseSession: vi.fn(),
  getNextXtseMarketOpen: vi.fn(() => new Date("2026-10-01T13:30:00.000Z")),
  getNextWeekdayTimeInZone: vi.fn(() => new Date("2026-10-01T11:30:00.000Z")),
}));

import { generateAndJournalDailyEngineReport } from "@/lib/trading-engine/daily-engine-report";
import { getXtseSession } from "@/lib/trading-engine/xtse-calendar";
import { runWatchlistScannerTick } from "@/worker/watchlist-scanner";
import { runScheduledTaskHandler } from "../task-registry";
import type { ScheduledTaskRecord } from "../task-types";

const reportMock = vi.mocked(generateAndJournalDailyEngineReport);
const sessionMock = vi.mocked(getXtseSession);
const scannerMock = vi.mocked(runWatchlistScannerTick);

function task(): ScheduledTaskRecord {
  return {
    id: "task-1",
    type: "account.autonomous-paper-engine.tick",
    status: "scheduled",
    enabled: true,
    userId: "user-1",
    accountId: "acct-1",
    payload: { autonomousPaperEngine: true },
    runAt: new Date("2026-09-30T20:00:00.000Z"),
    intervalMs: 60_000,
    lockedAt: null,
    lockedBy: null,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    lastRunAt: null,
    nextRunAt: null,
    singletonKey: "scanner",
    createdAt: new Date("2026-09-30T13:00:00.000Z"),
    updatedAt: new Date("2026-09-30T13:00:00.000Z"),
  };
}

describe("scheduled autonomous scanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T20:01:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([undefined, true, false])("forwards scheduled routing option %s without requiring an opt-in", async (useV2Strategy) => {
    sessionMock.mockReturnValue({ isOpen: true } as never);
    const scheduledTask = task();
    scheduledTask.payload = useV2Strategy === undefined ? {} : { useV2Strategy };

    await runScheduledTaskHandler(scheduledTask);

    expect(scannerMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: true,
      ...(useV2Strategy === undefined ? {} : { useV2Strategy }),
    });
    expect(reportMock).not.toHaveBeenCalled();
  });

  it("preserves non-autonomous scheduled shadow scans", async () => {
    sessionMock.mockReturnValue({ isOpen: true } as never);
    const scheduledTask = task();
    scheduledTask.payload = { autonomousPaperEngine: false };

    await runScheduledTaskHandler(scheduledTask);

    expect(scannerMock).toHaveBeenCalledWith({
      userId: "user-1", accountId: "acct-1", autonomousPaperEngine: false,
    });
    expect(reportMock).not.toHaveBeenCalled();
  });

  it("generates the daily report on the first autonomous tick after market close", async () => {
    const session = {
      venue: "XTSE",
      timezone: "America/Toronto",
      sessionDate: "2026-09-30",
      status: "CLOSED",
      isMarketDay: true,
      isOpen: false,
      isEarlyClose: false,
      openAt: new Date("2026-09-30T13:30:00.000Z"),
      closeAt: new Date("2026-09-30T20:00:00.000Z"),
      entryOpenAt: new Date("2026-09-30T13:40:00.000Z"),
      entryCloseAt: new Date("2026-09-30T19:30:00.000Z"),
      forcedExitAt: new Date("2026-09-30T19:30:00.000Z"),
      reason: null,
    } as const;
    sessionMock.mockReturnValue(session);
    reportMock.mockResolvedValue({ diagnosis: { verdict: "BAD_MARKET" } } as never);

    const result = await runScheduledTaskHandler(task());

    expect(reportMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      session,
      now: new Date("2026-09-30T20:01:00.000Z"),
    });
    expect(scannerMock).not.toHaveBeenCalled();
    expect(result).toEqual({ nextRunAt: new Date("2026-10-01T11:30:00.000Z") });
  });

  it("does not generate a daily report for non-autonomous scanner ticks", async () => {
    sessionMock.mockReturnValue({
      venue: "XTSE",
      timezone: "America/Toronto",
      sessionDate: "2026-09-30",
      status: "CLOSED",
      isMarketDay: true,
      isOpen: false,
      isEarlyClose: false,
      openAt: new Date("2026-09-30T13:30:00.000Z"),
      closeAt: new Date("2026-09-30T20:00:00.000Z"),
      entryOpenAt: null,
      entryCloseAt: null,
      forcedExitAt: null,
      reason: null,
    });

    const nonAutonomous = task();
    nonAutonomous.payload = { autonomousPaperEngine: false };
    await runScheduledTaskHandler(nonAutonomous);

    expect(reportMock).not.toHaveBeenCalled();
  });
});
