import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/auth/account-access", () => ({
  canAccessAccountMode: vi.fn(() => true),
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

import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { fillEngine } from "@/lib/trading/fill-engine";
import { DELETE, GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessAccountModeMock = canAccessAccountMode as ReturnType<typeof vi.fn>;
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
    authMock.mockResolvedValue({ userId: "user-1", accountId: null, scopes: ["sandbox:read", "sandbox:write"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    canAccessAccountModeMock.mockReturnValue(true);
    fillEngineMock.executeFill.mockResolvedValue(undefined);
  });

  describe("GET", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(401);
    });

    it("returns 404 when account does not exist", async () => {
      resolveAccountMock.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: "Account not found" });
    });

    it("returns 404 when position does not exist", async () => {
      prismaMock.position.findUnique.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ error: "Position not found" });
    });

    it("returns 403 when auth scopes cannot read the resolved account mode", async () => {
      canAccessAccountModeMock.mockReturnValue(false);

      const res = await GET(new Request("http://localhost"), ctx("aapl"));

      expect(res.status).toBe(403);
      expect(prismaMock.position.findUnique).not.toHaveBeenCalled();
    });

    it("returns position for normalized symbol", async () => {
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
      prismaMock.position.findUnique.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(404);
    });

    it("returns 403 when auth scopes cannot write the resolved sandbox account", async () => {
      canAccessAccountModeMock.mockReturnValue(false);

      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));

      expect(res.status).toBe(403);
      expect(prismaMock.position.findUnique).not.toHaveBeenCalled();
    });

    it("creates market sell order and executes fill", async () => {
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
      prismaMock.position.findUnique.mockResolvedValue({ quantity: 2 });
      mdsMock.getQuote.mockRejectedValue(new Error("market down"));

      const res = await DELETE(new Request("http://localhost"), ctx("aapl"));
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({ error: "Failed to close position" });
    });
  });
});
