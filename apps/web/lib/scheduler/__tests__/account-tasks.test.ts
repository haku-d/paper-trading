import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    account: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock("../task-queue", () => ({
  ensureRecurringTask: vi.fn(),
  setAccountTasksEnabled: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { ensureRecurringTask, setAccountTasksEnabled } from "../task-queue";
import { ensureAccountExecutionTasks, reconcileScheduledAccountTasks } from "../account-tasks";

const ensureRecurringTaskMock = vi.mocked(ensureRecurringTask);
const setAccountTasksEnabledMock = vi.mocked(setAccountTasksEnabled);
const findManyMock = vi.mocked(prisma.account.findMany);

describe("account scheduled tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureRecurringTaskMock.mockResolvedValue({} as never);
    setAccountTasksEnabledMock.mockResolvedValue(0);
  });

  it("uses the watchlist scan task as the single scanner task in autonomous mode", async () => {
    await ensureAccountExecutionTasks({
      userId: "user-1",
      accountId: "acct-1",
      orderDispatch: false,
      equitySnapshots: false,
      liveAccountSync: false,
      shadowScanner: true,
      autonomousPaperEngine: true,
    });

    expect(ensureRecurringTaskMock).toHaveBeenCalledTimes(1);
    expect(ensureRecurringTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "account.watchlist-scan.tick",
      userId: "user-1",
      accountId: "acct-1",
      payload: { autonomousPaperEngine: true },
    }));
    expect(ensureRecurringTaskMock).not.toHaveBeenCalledWith(expect.objectContaining({
      type: "account.autonomous-paper-engine.tick",
    }));
    expect(setAccountTasksEnabledMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      enabled: false,
      types: [
        "account.autonomous-paper-engine.tick",
        "account.order-monitor.tick",
        "account.equity-snapshot.tick",
        "account.live-account-sync.tick",
      ],
    });
  });

  it("stores explicit pre-market preparation opt-in in the scanner task payload", async () => {
    await ensureAccountExecutionTasks({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: true,
      prepareWatchlistBeforeOpen: true,
    });

    expect(ensureRecurringTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "account.watchlist-scan.tick",
      payload: { autonomousPaperEngine: true, prepareWatchlistBeforeOpen: true },
    }));
  });

  it("does not create watchlist scanner tasks during default worker reconciliation", async () => {
    findManyMock.mockResolvedValue([{ id: "acct-1", userId: "user-1", mode: "SANDBOX" }] as never);

    await reconcileScheduledAccountTasks();

    expect(ensureRecurringTaskMock).toHaveBeenCalledTimes(3);
    expect(ensureRecurringTaskMock).not.toHaveBeenCalledWith(expect.objectContaining({
      type: "account.watchlist-scan.tick",
    }));
    expect(setAccountTasksEnabledMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      enabled: false,
      types: ["account.autonomous-paper-engine.tick", "account.watchlist-scan.tick"],
    });
  });

  it("disables an existing watchlist scanner task when autonomous paper is turned off", async () => {
    await ensureAccountExecutionTasks({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: false,
    });

    expect(ensureRecurringTaskMock).not.toHaveBeenCalledWith(expect.objectContaining({
      type: "account.watchlist-scan.tick",
    }));
    expect(setAccountTasksEnabledMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      enabled: false,
      types: ["account.autonomous-paper-engine.tick", "account.watchlist-scan.tick"],
    });
  });
});
