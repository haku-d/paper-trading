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
      scannerAccountId: null,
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

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/scheduler/task-queue", () => ({
  enqueueScheduledTask: vi.fn(),
  getAccountSchedulerStatus: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/lib/scheduler/worker-heartbeat", () => ({
  getActiveWorkerHeartbeat: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
  },
}));

import { auth } from "@/auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { prisma } from "@/lib/db";
import { assertUserAccount, enableAccountExecutionTasks } from "@/lib/scheduler/account-tasks";
import { getActiveWorkerHeartbeat } from "@/lib/scheduler/worker-heartbeat";
import { startExecutionPlaneWorker } from "@/worker/execution-plane";
import { GET, POST } from "./route";

const authMock = vi.mocked(auth);
const startExecutionPlaneWorkerMock = vi.mocked(startExecutionPlaneWorker);
const resolveAccountMock = vi.mocked(resolveAccount);
const assertUserAccountMock = vi.mocked(assertUserAccount);
const enableAccountExecutionTasksMock = vi.mocked(enableAccountExecutionTasks);
const getActiveWorkerHeartbeatMock = vi.mocked(getActiveWorkerHeartbeat);
const userFindUniqueMock = vi.mocked(prisma.user.findUnique);

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/v1/trade/worker", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("GET /api/v1/trade/worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ user: { id: "user-1" } } as never);
  });

  it("reports online when a dedicated worker heartbeat is fresh", async () => {
    getActiveWorkerHeartbeatMock.mockResolvedValue({
      id: "heartbeat-1",
      workerId: "execution-plane:worker",
      processId: 456,
      status: "running",
      startedAt: new Date("2026-09-30T12:00:00.000Z"),
      lastSeenAt: new Date("2026-09-30T12:00:05.000Z"),
      stoppedAt: null,
      config: null,
      lastError: null,
      createdAt: new Date("2026-09-30T12:00:00.000Z"),
      updatedAt: new Date("2026-09-30T12:00:05.000Z"),
    } as never);

    const res = await GET(new Request("http://localhost/api/v1/trade/worker?accountId=acct-1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.worker.running).toBe(true);
    expect(body.worker.processId).toBe(456);
    expect(body.worker.startedAt).toBe("2026-09-30T12:00:00.000Z");
  });
});

describe("POST /api/v1/trade/worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.VERCEL;
    authMock.mockResolvedValue({ user: { id: "user-1" } } as never);
    resolveAccountMock.mockResolvedValue({ id: "acct-1", userId: "user-1", mode: "SANDBOX" } as never);
    assertUserAccountMock.mockResolvedValue({ id: "acct-1", userId: "user-1", mode: "SANDBOX" });
    userFindUniqueMock.mockResolvedValue({ timezone: "America/Toronto", autonomousPaperStartTime: "07:30" } as never);
  });

  it("does not start the in-process worker on Vercel", async () => {
    process.env.VERCEL = "1";

    const res = await POST(jsonRequest({ action: "start" }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("cannot be started from a Vercel serverless function");
    expect(startExecutionPlaneWorkerMock).not.toHaveBeenCalled();
  });

  it("starts the worker outside Vercel with the resolved account for autonomous scans", async () => {
    const res = await POST(jsonRequest({ action: "start", autonomousPaperEngine: true }));

    expect(res.status).toBe(200);
    expect(resolveAccountMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: null,
      scopes: ["sandbox:read", "sandbox:write"],
      mode: "session",
    }, expect.any(Request));
    expect(startExecutionPlaneWorkerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        autonomousPaperEngine: true,
        scannerUserId: "user-1",
        scannerAccountId: "acct-1",
      }),
    );
  });

  it("validates an explicit account before starting the worker", async () => {
    const res = await POST(jsonRequest({ action: "start", autonomousPaperEngine: true, accountId: "acct-explicit" }));

    expect(res.status).toBe(200);
    expect(assertUserAccountMock).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-explicit" });
    expect(resolveAccountMock).not.toHaveBeenCalled();
    expect(startExecutionPlaneWorkerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scannerAccountId: "acct-1",
      }),
    );
  });

  it("rejects autonomous worker start when no account can be resolved", async () => {
    resolveAccountMock.mockResolvedValue(null);

    const res = await POST(jsonRequest({ action: "start", autonomousPaperEngine: true }));
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error).toBe("An account is required to start autonomous paper scanning");
    expect(startExecutionPlaneWorkerMock).not.toHaveBeenCalled();
  });

  it("enables autonomous paper and opts into pre-market candidate preparation when requested", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-29T10:00:00.000Z"));

    try {
      const res = await POST(jsonRequest({
        action: "enable-autonomous-paper",
        accountId: "acct-1",
        prepareWatchlistBeforeOpen: true,
      }));

      expect(res.status).toBe(200);
      expect(assertUserAccountMock).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-1" });
      expect(enableAccountExecutionTasksMock).toHaveBeenCalledWith({
        userId: "user-1",
        accountId: "acct-1",
        autonomousPaperEngine: true,
        autonomousPaperStartTime: "07:30",
        autonomousPaperStartTimezone: "America/Toronto",
        prepareWatchlistBeforeOpen: true,
        runAt: new Date("2026-09-29T11:30:00.000Z"),
      });
    } finally {
      vi.useRealTimers();
    }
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
