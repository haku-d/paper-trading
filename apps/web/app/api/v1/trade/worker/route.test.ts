import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/worker/execution-plane", () => ({
  getExecutionPlaneSchedulerStatus: vi.fn(() => Promise.resolve({
    running: false,
    queue: { byStatus: {}, dueTasks: 0, runningTasks: 0 },
  })),
  getExecutionPlaneWorkerStatus: vi.fn(() => ({
    running: false,
    startedAt: null,
    stoppedAt: null,
    config: {
      orderDispatch: true,
      equitySnapshots: true,
      liveAccountSync: true,
      shadowScanner: true,
      autonomousPaperEngine: false,
      scannerUserId: null,
    },
    scanner: { running: false, userId: null },
    processId: 123,
  })),
  startExecutionPlaneWorker: vi.fn(),
  stopExecutionPlaneWorker: vi.fn(),
}));

vi.mock("@/lib/scheduler/account-tasks", () => ({
  assertUserAccount: vi.fn(),
  disableAccountExecutionTasks: vi.fn(),
  enableAccountExecutionTasks: vi.fn(),
}));

vi.mock("@/lib/scheduler/task-queue", () => ({
  enqueueScheduledTask: vi.fn(),
  getAccountSchedulerStatus: vi.fn(),
}));

import { auth } from "@/auth";
import { assertUserAccount, enableAccountExecutionTasks } from "@/lib/scheduler/account-tasks";
import { startExecutionPlaneWorker } from "@/worker/execution-plane";
import { POST } from "./route";

const authMock = vi.mocked(auth);
const startExecutionPlaneWorkerMock = vi.mocked(startExecutionPlaneWorker);
const assertUserAccountMock = vi.mocked(assertUserAccount);
const enableAccountExecutionTasksMock = vi.mocked(enableAccountExecutionTasks);

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/v1/trade/worker", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/trade/worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.VERCEL;
    authMock.mockResolvedValue({ user: { id: "user-1" } } as never);
    assertUserAccountMock.mockResolvedValue({ id: "acct-1", userId: "user-1", mode: "SANDBOX" });
  });

  it("does not start the in-process worker on Vercel", async () => {
    process.env.VERCEL = "1";

    const res = await POST(jsonRequest({ action: "start" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("cannot be started from a Vercel serverless function");
    expect(startExecutionPlaneWorkerMock).not.toHaveBeenCalled();
  });

  it("starts the worker outside Vercel", async () => {
    const res = await POST(jsonRequest({ action: "start", autonomousPaperEngine: true }));

    expect(res.status).toBe(200);
    expect(startExecutionPlaneWorkerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        autonomousPaperEngine: true,
        scannerUserId: "user-1",
      }),
    );
  });

  it("enables account-scoped autonomous paper through scheduled tasks", async () => {
    const res = await POST(jsonRequest({
      action: "enable-autonomous-paper",
      accountId: "acct-1",
    }));

    expect(res.status).toBe(200);
    expect(assertUserAccountMock).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-1" });
    expect(enableAccountExecutionTasksMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: true,
    });
  });

  it("disables account-scoped autonomous paper through the watchlist scan task payload", async () => {
    const res = await POST(jsonRequest({
      action: "disable-autonomous-paper",
      accountId: "acct-1",
    }));

    expect(res.status).toBe(200);
    expect(enableAccountExecutionTasksMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: false,
    });
  });
});
