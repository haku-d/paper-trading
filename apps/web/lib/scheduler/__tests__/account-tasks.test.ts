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

import { ensureRecurringTask, setAccountTasksEnabled } from "../task-queue";
import { ensureAccountExecutionTasks } from "../account-tasks";

const ensureRecurringTaskMock = vi.mocked(ensureRecurringTask);
const setAccountTasksEnabledMock = vi.mocked(setAccountTasksEnabled);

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
      types: ["account.autonomous-paper-engine.tick"],
    });
  });
});
