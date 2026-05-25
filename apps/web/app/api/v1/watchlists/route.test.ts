import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    watchlist: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { GET, POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  watchlist: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
};

describe("/api/v1/watchlists", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("GET", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);
      const res = await GET(new Request("http://localhost/api/v1/watchlists"));
      expect(res.status).toBe(401);
    });

    it("maps _count.items to symbolCount", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findMany.mockResolvedValue([
        {
          id: "w1",
          name: "Tech",
          isDefault: true,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          _count: { items: 2 },
        },
      ]);

      const res = await GET(new Request("http://localhost/api/v1/watchlists"));
      const body = await res.json();

      expect(prismaMock.watchlist.findMany).toHaveBeenCalledWith({
        where: { userId: "user-1" },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        select: {
          id: true,
          name: true,
          isDefault: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { items: true } },
        },
      });
      expect(res.status).toBe(200);
      expect(body.watchlists[0]).toMatchObject({
        id: "w1",
        name: "Tech",
        symbolCount: 2,
      });
      expect(body.watchlists[0]._count).toBeUndefined();
    });

    it("returns 500 when listing fails", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.findMany.mockRejectedValue(new Error("db"));
      const res = await GET(new Request("http://localhost/api/v1/watchlists"));
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({ error: "Failed to fetch watchlists" });
    });
  });

  describe("POST", () => {
    it("returns 400 for invalid json body", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await POST(
        new Request("http://localhost/api/v1/watchlists", { method: "POST", body: "{bad" }),
      );
      expect(res.status).toBe(400);
    });

    it("returns 422 for invalid payload", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      const res = await POST(
        new Request("http://localhost/api/v1/watchlists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "" }),
        }),
      );
      expect(res.status).toBe(422);
    });

    it("creates watchlist for authenticated user", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      prismaMock.watchlist.create.mockResolvedValue({ id: "w1", name: "Tech" });

      const res = await POST(
        new Request("http://localhost/api/v1/watchlists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Tech" }),
        }),
      );

      expect(prismaMock.watchlist.create).toHaveBeenCalledWith({
        data: { userId: "user-1", name: "Tech" },
      });
      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toEqual({ watchlist: { id: "w1", name: "Tech" } });
    });
  });
});
