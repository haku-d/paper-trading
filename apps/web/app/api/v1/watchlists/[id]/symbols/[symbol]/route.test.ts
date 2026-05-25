import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    watchlist: {
      findUnique: vi.fn(),
    },
    watchlistItem: {
      delete: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { DELETE } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  watchlist: { findUnique: ReturnType<typeof vi.fn> };
  watchlistItem: { delete: ReturnType<typeof vi.fn> };
};
const ctx = (id: string, symbol: string) => ({
  params: Promise.resolve({ id, symbol }),
});

describe("DELETE /api/v1/watchlists/[id]/symbols/[symbol]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 404 when watchlist is missing/non-owned", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.watchlist.findUnique.mockResolvedValue(null);
    const res = await DELETE(new Request("http://localhost"), ctx("w1", "aapl"));
    expect(res.status).toBe(404);
  });

  it("deletes symbol with decoded and normalized ticker", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-1" });

    const res = await DELETE(new Request("http://localhost"), ctx("w1", "%5Egspc"));

    expect(prismaMock.watchlistItem.delete).toHaveBeenCalledWith({
      where: {
        watchlistId_symbol: { watchlistId: "w1", symbol: "^GSPC" },
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true });
  });

  it("returns 404 when symbol record does not exist (P2025)", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-1" });
    prismaMock.watchlistItem.delete.mockRejectedValue(
      Object.assign(new Error("not found"), { code: "P2025" }),
    );

    const res = await DELETE(new Request("http://localhost"), ctx("w1", "AAPL"));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: "Symbol not found in this watchlist",
    });
  });
});
