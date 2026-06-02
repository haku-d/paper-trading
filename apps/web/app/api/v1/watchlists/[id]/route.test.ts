import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    watchlist: {
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { DELETE, GET, PATCH } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  watchlist: {
    findUnique: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
};
const mdsMock = marketDataService as unknown as { getQuotes: ReturnType<typeof vi.fn> };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("/api/v1/watchlists/[id]", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("GET", () => {
    it("returns 404 when watchlist is missing or not owned", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findUnique.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost"), ctx("w1"));
      expect(res.status).toBe(404);
    });

    it("returns watchlist with quote-enriched items", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findUnique.mockResolvedValue({
        id: "w1",
        userId: "user-1",
        name: "Tech",
        isDefault: false,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        items: [
          { id: "i1", symbol: "AAPL", addedAt: new Date("2026-01-01T00:00:00.000Z") },
          { id: "i2", symbol: "MSFT", addedAt: new Date("2026-01-01T00:00:00.000Z") },
        ],
      });
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 200 }]);

      const res = await GET(new Request("http://localhost"), ctx("w1"));
      const body = await res.json();

      expect(mdsMock.getQuotes).toHaveBeenCalledWith(["AAPL", "MSFT"]);
      expect(body.watchlist.items).toEqual([
        expect.objectContaining({ symbol: "AAPL", quote: { symbol: "AAPL", price: 200 } }),
        expect.objectContaining({ symbol: "MSFT", quote: null }),
      ]);
    });
  });

  describe("PATCH", () => {
    it("returns 400 for invalid json", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await PATCH(new Request("http://localhost", { method: "PATCH", body: "{bad" }), ctx("w1"));
      expect(res.status).toBe(400);
    });

    it("returns 422 for invalid payload", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await PATCH(
        new Request("http://localhost", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "" }),
        }),
        ctx("w1"),
      );
      expect(res.status).toBe(422);
    });

    it("returns 404 for missing/non-owned watchlist", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-2" });
      const res = await PATCH(
        new Request("http://localhost", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "New Name" }),
        }),
        ctx("w1"),
      );
      expect(res.status).toBe(404);
    });

    it("updates watchlist name", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-1" });
      prismaMock.watchlist.update.mockResolvedValue({ id: "w1", name: "New Name" });
      const res = await PATCH(
        new Request("http://localhost", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "New Name" }),
        }),
        ctx("w1"),
      );
      expect(prismaMock.watchlist.update).toHaveBeenCalledWith({
        where: { id: "w1" },
        data: { name: "New Name" },
      });
      expect(res.status).toBe(200);
    });
  });

  describe("DELETE", () => {
    it("returns 404 for missing/non-owned watchlist", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findUnique.mockResolvedValue(null);
      const res = await DELETE(new Request("http://localhost"), ctx("w1"));
      expect(res.status).toBe(404);
    });

    it("deletes watchlist and returns success", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-1" });
      const res = await DELETE(new Request("http://localhost"), ctx("w1"));
      expect(prismaMock.watchlist.delete).toHaveBeenCalledWith({ where: { id: "w1" } });
      await expect(res.json()).resolves.toEqual({ success: true });
    });
  });
});
