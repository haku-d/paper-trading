import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    position: { findUnique: vi.fn() },
    order: { create: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: {
    executeFill: vi.fn(),
  },
}));

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { fillEngine } from "@/lib/trading/fill-engine";
import { DELETE, GET } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: { findFirst: ReturnType<typeof vi.fn> };
  position: { findUnique: ReturnType<typeof vi.fn> };
  order: { create: ReturnType<typeof vi.fn> };
};
const mdsMock = marketDataService as unknown as { getQuote: ReturnType<typeof vi.fn> };
const fillEngineMock = fillEngine as unknown as { executeFill: ReturnType<typeof vi.fn> };

const ctx = (symbol: string) => ({ params: Promise.resolve({ symbol }) });

describe("/api/v1/positions/[symbol]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fillEngineMock.executeFill.mockResolvedValue(undefined);
  });

  describe("GET", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(401);
    });

    it("returns 404 when account does not exist", async () => {
      authMock.mockResolvedValue({ user: { id: "user-1" } });
      prismaMock.account.findFirst.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: "Account not found" });
    });

    it("returns 404 when position does not exist", async () => {
      authMock.mockResolvedValue({ user: { id: "user-1" } });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
      prismaMock.position.findUnique.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: "Position not found" });
    });

    it("returns position for normalized symbol", async () => {
      authMock.mockResolvedValue({ user: { id: "user-1" } });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
      prismaMock.position.findUnique.mockResolvedValue({ symbol: "AAPL", quantity: 1 });
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(prismaMock.position.findUnique).toHaveBeenCalledWith({
        where: { accountId_symbol: { accountId: "acct-1", symbol: "AAPL" } },
      });
      expect(res.status).toBe(200);
    });
  });

  describe("DELETE", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(401);
    });

    it("returns 404 when position does not exist", async () => {
      authMock.mockResolvedValue({ user: { id: "user-1" } });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
      prismaMock.position.findUnique.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(404);
    });

    it("creates market sell order and executes fill", async () => {
      authMock.mockResolvedValue({ user: { id: "user-1" } });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
      prismaMock.position.findUnique.mockResolvedValue({ quantity: 2 });
      mdsMock.getQuote.mockResolvedValue({ price: 150.1234 });
      prismaMock.order.create.mockResolvedValue({ id: "ord-1", account: { id: "acct-1" } });

      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));
      const body = await res.json();

      expect(mdsMock.getQuote).toHaveBeenCalledWith("AAPL");
      expect(prismaMock.order.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            accountId: "acct-1",
            symbol: "AAPL",
            side: "SELL",
            orderType: "MARKET",
            status: "ACCEPTED",
            acceptedAt: expect.any(Date),
          }),
          include: { account: true },
        }),
      );
      expect(fillEngineMock.executeFill).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(200);
      expect(body.message).toBe("Position in AAPL closed");
      expect(Number(body.fillPrice)).toBeCloseTo(150.1234, 4);
    });

    it("returns 500 when close-position flow throws", async () => {
      authMock.mockResolvedValue({ user: { id: "user-1" } });
      prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
      prismaMock.position.findUnique.mockResolvedValue({ quantity: 2 });
      mdsMock.getQuote.mockRejectedValue(new Error("market down"));

      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({ error: "Failed to close position" });
    });
  });
});
