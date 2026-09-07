import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    transaction: { findMany: vi.fn() },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: { findFirst: ReturnType<typeof vi.fn> };
  transaction: { findMany: ReturnType<typeof vi.fn> };
};

describe("GET /api/v1/transactions", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const req = new NextRequest("http://localhost/api/v1/transactions");
    const res = await GET(req);

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns empty transactions when sandbox account does not exist", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue(null);

    const req = new NextRequest("http://localhost/api/v1/transactions");
    const res = await GET(req);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ transactions: [] });
    expect(prismaMock.transaction.findMany).not.toHaveBeenCalled();
  });

  it("queries with limit and cursor when provided", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.transaction.findMany.mockResolvedValue([]);

    const req = new NextRequest(
      "http://localhost/api/v1/transactions?limit=25&cursor=txn_1",
    );
    const res = await GET(req);

    expect(prismaMock.transaction.findMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
      orderBy: { occurredAt: "desc" },
      take: 25,
      skip: 1,
      cursor: { id: "txn_1" },
    });
    expect(res.status).toBe(200);
  });

  it("maps numeric and timestamp fields in response payload", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.transaction.findMany.mockResolvedValue([
      {
        id: "txn_1",
        type: "BUY",
        symbol: "AAPL",
        qty: 2,
        price: 150.25,
        amount: 300.5,
        balance: 9700.75,
        description: "Bought 2 AAPL @ $150.25",
        occurredAt: new Date("2026-05-01T12:00:00.000Z"),
      },
      {
        id: "txn_2",
        type: "DEPOSIT",
        symbol: null,
        qty: null,
        price: null,
        amount: 10000,
        balance: 10000,
        description: "Initial deposit",
        occurredAt: new Date("2026-05-01T11:00:00.000Z"),
      },
    ]);

    const req = new NextRequest("http://localhost/api/v1/transactions");
    const res = await GET(req);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      transactions: [
        {
          id: "txn_1",
          type: "BUY",
          symbol: "AAPL",
          qty: 2,
          price: 150.25,
          amount: 300.5,
          balance: 9700.75,
          description: "Bought 2 AAPL @ $150.25",
          occurredAt: "2026-05-01T12:00:00.000Z",
        },
        {
          id: "txn_2",
          type: "DEPOSIT",
          symbol: null,
          qty: null,
          price: null,
          amount: 10000,
          balance: 10000,
          description: "Initial deposit",
          occurredAt: "2026-05-01T11:00:00.000Z",
        },
      ],
    });
  });
});
