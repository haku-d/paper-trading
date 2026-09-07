import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    account: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    position: {
      deleteMany: vi.fn(),
    },
    order: {
      deleteMany: vi.fn(),
    },
    transaction: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
    equitySnapshot: {
      deleteMany: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  account: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  position: { deleteMany: ReturnType<typeof vi.fn> };
  order: { deleteMany: ReturnType<typeof vi.fn> };
  transaction: {
    deleteMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  equitySnapshot: { deleteMany: ReturnType<typeof vi.fn> };
};

describe("POST /api/v1/accounts/sandbox/reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(new Request("http://localhost/api/v1/accounts/sandbox/reset", { method: "POST" }));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 404 when sandbox account is not found", async () => {
    authMock.mockResolvedValue({ userId: "user-1", accountId: null, scopes: ["sandbox:write"], mode: "session" });
    prismaMock.account.findFirst.mockResolvedValue(null);

    const res = await POST(new Request("http://localhost/api/v1/accounts/sandbox/reset", { method: "POST" }));

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: "Sandbox account not found",
    });
  });

  it("wipes sandbox activity and restores initial balance", async () => {
    authMock.mockResolvedValue({ userId: "user-1", accountId: null, scopes: ["sandbox:write"], mode: "session" });
    prismaMock.account.findFirst.mockResolvedValue({
      id: "acct-1",
      initialBalance: { toString: () => "10000" },
    });
    prismaMock.$transaction.mockImplementation(async (cb: (tx: typeof prismaMock) => Promise<void>) => {
      await cb(prismaMock);
    });

    const res = await POST(new Request("http://localhost/api/v1/accounts/sandbox/reset", { method: "POST" }));

    expect(prismaMock.position.deleteMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
    });
    expect(prismaMock.order.deleteMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
    });
    expect(prismaMock.transaction.deleteMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
    });
    expect(prismaMock.equitySnapshot.deleteMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
    });
    expect(prismaMock.account.update).toHaveBeenCalledWith({
      where: { id: "acct-1" },
      data: { cashBalance: { toString: expect.any(Function) } },
    });
    expect(prismaMock.transaction.create).toHaveBeenCalledWith({
      data: {
        accountId: "acct-1",
        type: "DEPOSIT",
        amount: { toString: expect.any(Function) },
        balance: { toString: expect.any(Function) },
        description: "Account reset — initial deposit",
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, cashBalance: 10000 });
  });
});
