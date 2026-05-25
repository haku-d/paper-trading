import { Prisma } from "@prisma/client";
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
      create: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  watchlist: { findUnique: ReturnType<typeof vi.fn> };
  watchlistItem: { create: ReturnType<typeof vi.fn> };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("POST /api/v1/watchlists/[id]/symbols", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 400 for invalid json", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await POST(new Request("http://localhost", { method: "POST", body: "{bad" }), ctx("w1"));
    expect(res.status).toBe(400);
  });

  it("returns 422 for invalid symbol payload", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "" }),
      }),
      ctx("w1"),
    );
    expect(res.status).toBe(422);
  });

  it("returns 404 when watchlist not found or not owned", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-2" });
    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "aapl" }),
      }),
      ctx("w1"),
    );
    expect(res.status).toBe(404);
  });

  it("creates symbol item with normalized symbol", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-1" });
    prismaMock.watchlistItem.create.mockResolvedValue({ id: "i1", symbol: "AAPL" });

    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "aapl" }),
      }),
      ctx("w1"),
    );

    expect(prismaMock.watchlistItem.create).toHaveBeenCalledWith({
      data: {
        watchlistId: "w1",
        symbol: "AAPL",
      },
    });
    expect(res.status).toBe(201);
  });

  it("returns 409 for duplicate symbol (P2002)", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.watchlist.findUnique.mockResolvedValue({ id: "w1", userId: "user-1" });
    prismaMock.watchlistItem.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "AAPL" }),
      }),
      ctx("w1"),
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({
      error: "Symbol already exists in this watchlist",
    });
  });
});
