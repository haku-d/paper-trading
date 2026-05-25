import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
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
    fill: {
      deleteMany: vi.fn(),
    },
    transaction: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
    equitySnapshot: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
  },
}));

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { POST } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  position: { deleteMany: ReturnType<typeof vi.fn> };
  order: { deleteMany: ReturnType<typeof vi.fn> };
  fill: { deleteMany: ReturnType<typeof vi.fn> };
  transaction: {
    deleteMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  equitySnapshot: {
    deleteMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
};

describe("POST /api/v1/portfolio/reset", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 404 when sandbox account is not found", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.account.findFirst.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: "Sandbox account not found" });
  });

  it("clears activity, resets balance, and writes reset ledger records", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.account.findFirst.mockResolvedValue({
      id: "acct-1",
      initialBalance: 10000,
    });

    const res = await POST();
    const body = await res.json();

    expect(prismaMock.position.deleteMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
    });
    expect(prismaMock.order.deleteMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
    });
    expect(prismaMock.fill.deleteMany).toHaveBeenCalledWith({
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
      data: { cashBalance: 10000 },
    });
    expect(prismaMock.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-1",
          type: "DEPOSIT",
          amount: 10000,
          balance: 10000,
          description: "Sandbox account reset",
          occurredAt: expect.any(Date),
        }),
      }),
    );
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-1",
          equity: 10000,
          cash: 10000,
          marketValue: 0,
          snapshotAt: expect.any(Date),
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(body).toEqual({
      message: "Sandbox reset successful",
      cashBalance: 10000,
    });
  });
});
