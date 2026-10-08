import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    account: {
      findFirst: vi.fn(),
    },
    scheduledTask: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";

const mockAuth = vi.mocked(authenticateRequest);
const mockPrisma = vi.mocked(prisma);

function mockSession(userId = "user-1", accountId = "acct-1") {
  mockAuth.mockResolvedValue({ userId, accountId, scopes: ["read", "write"], mode: "session" });
}

function mockAccount(mode = "SANDBOX") {
  mockPrisma.account.findFirst.mockResolvedValue({
    id: "acct-1",
    userId: "user-1",
    mode,
    active: true,
  } as never);
}

describe("GET /api/v1/accounts/[id]/tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null);
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ id: "acct-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns tasks for the account", async () => {
    mockSession();
    mockAccount();
    mockPrisma.scheduledTask.findMany.mockResolvedValue([
      {
        id: "task-1",
        type: "account.autonomous-paper-engine.tick",
        status: "scheduled",
        enabled: true,
        lastRunAt: null,
        nextRunAt: new Date("2026-10-01T09:00:00Z"),
        lastError: null,
      },
    ] as never);

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ id: "acct-1" }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.tasks).toHaveLength(4);
    const task = json.tasks.find((item: { type: string }) => item.type === "account.autonomous-paper-engine.tick");
    expect(task?.meta.label).toBe("Autonomous Paper Engine");
    expect(task?.phantom).toBe(false);
  });

  it("returns 404 when account not found", async () => {
    mockSession();
    mockPrisma.account.findFirst.mockResolvedValue(null);
    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost"), {
      params: Promise.resolve({ id: "nonexistent" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("PATCH /api/v1/accounts/[id]/tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null);
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ taskType: "account.autonomous-paper-engine.tick", enabled: false }) }),
      { params: Promise.resolve({ id: "acct-1" }) },
    );
    expect(res.status).toBe(401);
  });

  it("disables a task", async () => {
    mockSession();
    mockAccount();
    mockPrisma.scheduledTask.updateMany.mockResolvedValue({ count: 1 } as never);

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskType: "account.autonomous-paper-engine.tick", enabled: false }),
      }),
      { params: Promise.resolve({ id: "acct-1" }) },
    );
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledTask.updateMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1", type: "account.autonomous-paper-engine.tick", userId: "user-1" },
      data: { enabled: false },
    });
  });

  it("reenables a task and resets status", async () => {
    mockSession();
    mockAccount();
    mockPrisma.scheduledTask.upsert.mockResolvedValue({} as never);

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskType: "account.autonomous-paper-engine.tick", enabled: true }),
      }),
      { params: Promise.resolve({ id: "acct-1" }) },
    );
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledTask.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { singletonKey: "system:user:user-1:account:acct-1:account.autonomous-paper-engine.tick" },
      create: expect.objectContaining({
        type: "account.autonomous-paper-engine.tick",
        userId: "user-1",
        accountId: "acct-1",
        enabled: true,
        status: "scheduled",
        singletonKey: "system:user:user-1:account:acct-1:account.autonomous-paper-engine.tick",
      }),
      update: { enabled: true, status: "scheduled", lastError: null, lockedAt: null, lockedBy: null },
    }));
  });

  it("returns success when disabling a missing task", async () => {
    mockSession();
    mockAccount();
    mockPrisma.scheduledTask.updateMany.mockResolvedValue({ count: 0 } as never);

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskType: "account.autonomous-paper-engine.tick", enabled: false }),
      }),
      { params: Promise.resolve({ id: "acct-1" }) },
    );
    expect(res.status).toBe(200);
  });

  it("returns 422 for invalid task type", async () => {
    mockSession();
    mockAccount();

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskType: "system.news-crawl.tick", enabled: false }),
      }),
      { params: Promise.resolve({ id: "acct-1" }) },
    );
    expect(res.status).toBe(422);
  });
});
