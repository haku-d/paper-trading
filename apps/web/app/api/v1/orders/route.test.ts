import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    account: { findFirst: vi.fn() },
    order: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    quoteCache: { findUnique: vi.fn() },
    position: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: {
    processNewOrder: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { DELETE, GET, POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const fillEngineMock = fillEngine as unknown as {
  processNewOrder: ReturnType<typeof vi.fn>;
};
const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  $executeRaw: ReturnType<typeof vi.fn>;
  account: { findFirst: ReturnType<typeof vi.fn> };
  order: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  quoteCache: { findUnique: ReturnType<typeof vi.fn> };
  position: { findUnique: ReturnType<typeof vi.fn> };
};

describe("/api/v1/orders route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fillEngineMock.processNewOrder.mockResolvedValue(undefined);
    prismaMock.$executeRaw.mockResolvedValue(1);
    prismaMock.$transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: prismaMock.$executeRaw,
        order: prismaMock.order,
      }),
    );
  });

  describe("GET", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost/api/v1/orders"));
      expect(res.status).toBe(401);
    });

    it("returns empty orders when sandbox account does not exist", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue(null);

      const res = await GET(new Request("http://localhost/api/v1/orders"));
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ orders: [] });
    });

    it("applies status/symbol filters and returns orders", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
      prismaMock.order.findMany.mockResolvedValue([{ id: "o-1", symbol: "AAPL" }]);

      const res = await GET(
        new Request("http://localhost/api/v1/orders?status=open&symbol=aapl&limit=20"),
      );

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            accountId: "acct-1",
            symbol: "AAPL",
            status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
          }),
          take: 20,
        }),
      );
      expect(res.status).toBe(200);
    });

    it("returns 500 when fetching orders fails", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
      prismaMock.order.findMany.mockRejectedValue(new Error("db"));

      const res = await GET(new Request("http://localhost/api/v1/orders"));
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({ error: "Failed to fetch orders" });
    });

    it("forbids sandbox-scoped API keys from reading live accounts", async () => {
      authMock.mockResolvedValue({
        userId: "user-1",
        accountId: "live-acct",
        scopes: ["sandbox:read"],
        mode: "api_key",
      });
      prismaMock.account.findFirst.mockResolvedValue({ id: "live-acct", mode: "LIVE" });

      const res = await GET(new Request("http://localhost/api/v1/orders"));

      expect(res.status).toBe(403);
      expect(prismaMock.order.findMany).not.toHaveBeenCalled();
    });
  });

  describe("POST", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await POST(new Request("http://localhost/api/v1/orders", { method: "POST" }));
      expect(res.status).toBe(401);
    });

    it("returns 400 for invalid json body", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await POST(
        new Request("http://localhost/api/v1/orders", { method: "POST", body: "{bad" }),
      );
      expect(res.status).toBe(400);
    });

    it("returns 422 when payload validation fails", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: "AAPL", side: "BUY", type: "MARKET" }),
        }),
      );
      expect(res.status).toBe(422);
    });

    it("returns 422 for insufficient buying power", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX", cashBalance: 100 });
      prismaMock.quoteCache.findUnique.mockResolvedValue({ lastPrice: 200 });
      prismaMock.$executeRaw.mockResolvedValue(0);

      const res = await POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol: "AAPL",
            side: "BUY",
            type: "MARKET",
            qty: 1,
          }),
        }),
      );

      expect(res.status).toBe(422);
      await expect(res.json()).resolves.toEqual({
        error: "Insufficient buying power",
        requestedReservation: 202,
      });
    });

    it("returns 422 for sell orders with insufficient shares", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX", cashBalance: 10000 });
      prismaMock.position.findUnique.mockResolvedValue({ quantity: 2 });
      prismaMock.$executeRaw.mockResolvedValue(0);

      const res = await POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol: "AAPL",
            side: "SELL",
            type: "MARKET",
            qty: 5,
          }),
        }),
      );

      expect(res.status).toBe(422);
      await expect(res.json()).resolves.toEqual({
        error: "Insufficient shares",
        requested: 5,
      });
    });

    it("forbids sandbox-scoped API keys from writing live accounts", async () => {
      authMock.mockResolvedValue({
        userId: "user-1",
        accountId: "live-acct",
        scopes: ["sandbox:write"],
        mode: "api_key",
      });
      prismaMock.account.findFirst.mockResolvedValue({
        id: "live-acct",
        mode: "LIVE",
        cashBalance: 10000,
      });

      const res = await POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol: "AAPL",
            side: "BUY",
            type: "MARKET",
            qty: 1,
          }),
        }),
      );

      expect(res.status).toBe(403);
      expect(prismaMock.order.create).not.toHaveBeenCalled();
    });

    it("creates a pending order for durable monitor dispatch", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX", cashBalance: 10000 });
      prismaMock.order.create.mockResolvedValue({ id: "ord-1", symbol: "AAPL" });

      const res = await POST(
        new Request("http://localhost/api/v1/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol: "aapl",
            side: "BUY",
            type: "MARKET",
            qty: 1,
          }),
        }),
      );

      expect(prismaMock.order.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            accountId: "acct-1",
            symbol: "AAPL",
            side: "BUY",
            orderType: "MARKET",
            status: "PENDING_NEW",
          }),
        }),
      );
      expect(fillEngineMock.processNewOrder).not.toHaveBeenCalled();
      expect(res.status).toBe(201);
    });
  });

  describe("DELETE", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost/api/v1/orders"));
      expect(res.status).toBe(401);
    });

    it("returns 404 when sandbox account does not exist", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost/api/v1/orders"));
      expect(res.status).toBe(404);
    });

    it("rejects bulk cancel for live accounts without mutating local orders", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "live-acct", mode: "LIVE" });

      const res = await DELETE(new Request("http://localhost/api/v1/orders"));

      expect(res.status).toBe(501);
      await expect(res.json()).resolves.toEqual({
        error: "Bulk cancel is not supported for live accounts",
      });
      expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    });

    it("cancels open orders and returns count", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
      prismaMock.order.findMany.mockResolvedValue([
        { id: "ord-1", accountId: "acct-1", symbol: "AAPL", reservedCash: 100, reservedQty: 0 },
        { id: "ord-2", accountId: "acct-1", symbol: "AAPL", reservedCash: 0, reservedQty: 2 },
        { id: "ord-3", accountId: "acct-1", symbol: "AAPL", reservedCash: 50, reservedQty: 0 },
      ]);
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      const res = await DELETE(new Request("http://localhost/api/v1/orders?symbol=aapl"));

      expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "ord-1",
          }),
          data: expect.objectContaining({
            status: "CANCELED",
            canceledAt: expect.any(Date),
          }),
        }),
      );
      expect(prismaMock.$executeRaw).toHaveBeenCalled();
      await expect(res.json()).resolves.toEqual({ canceledCount: 3 });
    });
  });
});
