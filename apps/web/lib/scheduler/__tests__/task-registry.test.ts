import { beforeEach, describe, expect, it, vi } from "vitest";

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
  isXtsePreMarketPreparationWindow: vi.fn(() => true),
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
    type: "account.watchlist-scan.tick",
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

  it("schedules opt-in preparation for 30 minutes before the next open", async () => {
    vi.setSystemTime(new Date("2026-09-30T12:30:00.000Z"));
    sessionMock.mockReturnValue({
      venue: "XTSE",
      timezone: "America/Toronto",
      sessionDate: "2026-09-30",
      status: "SCHEDULED",
      isMarketDay: true,
      isOpen: false,
      isEarlyClose: false,
      openAt: new Date("2026-09-30T13:30:00.000Z"),
      closeAt: new Date("2026-09-30T20:00:00.000Z"),
      entryOpenAt: new Date("2026-09-30T13:40:00.000Z"),
      entryCloseAt: new Date("2026-09-30T19:30:00.000Z"),
      forcedExitAt: new Date("2026-09-30T19:30:00.000Z"),
      reason: null,
    });
    const scannerTask = task();
    scannerTask.payload = { autonomousPaperEngine: true, prepareWatchlistBeforeOpen: true };

    const result = await runScheduledTaskHandler(scannerTask);

    expect(result).toEqual({ nextRunAt: new Date("2026-09-30T13:00:00.000Z") });
    expect(scannerMock).not.toHaveBeenCalled();
  });

  it("runs an opt-in candidate preparation tick before market open", async () => {
    vi.setSystemTime(new Date("2026-09-30T13:00:00.000Z"));
    sessionMock.mockReturnValue({
      venue: "XTSE",
      timezone: "America/Toronto",
      sessionDate: "2026-09-30",
      status: "SCHEDULED",
      isMarketDay: true,
      isOpen: false,
      isEarlyClose: false,
      openAt: new Date("2026-09-30T13:30:00.000Z"),
      closeAt: new Date("2026-09-30T20:00:00.000Z"),
      entryOpenAt: new Date("2026-09-30T13:40:00.000Z"),
      entryCloseAt: new Date("2026-09-30T19:30:00.000Z"),
      forcedExitAt: new Date("2026-09-30T19:30:00.000Z"),
      reason: null,
    });
    const scannerTask = task();
    scannerTask.payload = { autonomousPaperEngine: true, prepareWatchlistBeforeOpen: true };

    const result = await runScheduledTaskHandler(scannerTask);

    expect(result).toBeUndefined();
    expect(scannerMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: true,
      prepareWatchlistBeforeOpen: true,
      prepareOnly: true,
    });
  });

  it("does not generate a daily report for non-autonomous watchlist scans", async () => {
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
