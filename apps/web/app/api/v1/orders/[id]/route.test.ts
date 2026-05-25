import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    order: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { DELETE, GET, PATCH } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  order: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
};

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("/api/v1/orders/[id] route", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("GET", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("ord-1"));
      expect(res.status).toBe(401);
    });

    it("returns 404 when order is not found", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("ord-1"));
      expect(res.status).toBe(404);
    });

    it("returns order detail when found", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue({ id: "ord-1", fills: [] });
      const res = await GET(new Request("http://localhost"), ctx("ord-1"));
      expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
        where: { id: "ord-1", account: { userId: "user-1" } },
        include: { fills: true },
      });
      expect(res.status).toBe(200);
    });
  });

  describe("PATCH", () => {
    it("returns 400 for invalid json body", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await PATCH(new Request("http://localhost", { method: "PATCH", body: "{bad" }), ctx("ord-1"));
      expect(res.status).toBe(400);
    });

    it("returns 422 for invalid replacement payload", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await PATCH(
        new Request("http://localhost", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }),
        ctx("ord-1"),
      );
      expect(res.status).toBe(422);
    });

    it("returns 422 when order status is not modifiable", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue({ id: "ord-1", status: "FILLED" });
      const res = await PATCH(
        new Request("http://localhost", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qty: 2 }),
        }),
        ctx("ord-1"),
      );
      expect(res.status).toBe(422);
    });

    it("replaces a cancellable order", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue({
        id: "ord-1",
        status: "OPEN",
        accountId: "acct-1",
        symbol: "AAPL",
        side: "BUY",
        orderType: "LIMIT",
        timeInForce: "DAY",
        extendedHours: false,
        qty: 1,
        notional: null,
        limitPrice: 100,
        stopPrice: null,
        trailPercent: null,
        trailPrice: null,
      });
      prismaMock.order.create.mockResolvedValue({ id: "ord-2" });

      const res = await PATCH(
        new Request("http://localhost", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qty: 2, limit_price: 101 }),
        }),
        ctx("ord-1"),
      );

      expect(prismaMock.order.update).toHaveBeenCalledWith({
        where: { id: "ord-1" },
        data: { status: "REPLACED", canceledAt: expect.any(Date) },
      });
      expect(prismaMock.order.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            accountId: "acct-1",
            qty: 2,
            limitPrice: 101,
            status: "OPEN",
            acceptedAt: expect.any(Date),
          }),
        }),
      );
      expect(res.status).toBe(200);
    });
  });

  describe("DELETE", () => {
    it("returns 404 when order is not found", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost"), ctx("ord-1"));
      expect(res.status).toBe(404);
    });

    it("returns 422 when order status is not cancellable", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue({ id: "ord-1", status: "FILLED" });
      const res = await DELETE(new Request("http://localhost"), ctx("ord-1"));
      expect(res.status).toBe(422);
    });

    it("cancels the order when status is cancellable", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.order.findFirst.mockResolvedValue({ id: "ord-1", status: "OPEN" });
      prismaMock.order.update.mockResolvedValue({ id: "ord-1", status: "CANCELED" });

      const res = await DELETE(new Request("http://localhost"), ctx("ord-1"));

      expect(prismaMock.order.update).toHaveBeenCalledWith({
        where: { id: "ord-1" },
        data: { status: "CANCELED", canceledAt: expect.any(Date) },
      });
      expect(res.status).toBe(200);
    });
  });
});
