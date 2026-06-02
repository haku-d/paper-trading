import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    priceAlert: {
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
  priceAlert: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
};

describe("/api/v1/alerts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/alerts"));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("lists alerts for the authenticated user", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.priceAlert.findMany.mockResolvedValue([
      { id: "alert-1", symbol: "AAPL", triggered: false },
    ]);

    const res = await GET(new Request("http://localhost/api/v1/alerts"));

    expect(prismaMock.priceAlert.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      orderBy: [{ triggered: "asc" }, { createdAt: "desc" }],
      select: {
        id: true,
        symbol: true,
        condition: true,
        threshold: true,
        note: true,
        triggered: true,
        triggeredAt: true,
        createdAt: true,
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      alerts: [{ id: "alert-1", symbol: "AAPL", triggered: false }],
    });
  });

  it("returns 422 for invalid create payload", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });

    const res = await POST(
      new Request("http://localhost/api/v1/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "", condition: "ABOVE", threshold: 10 }),
      }),
    );

    expect(res.status).toBe(422);
  });

  it("creates a sanitized alert", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.priceAlert.create.mockResolvedValue({
      id: "alert-1",
      symbol: "AAPL",
      condition: "ABOVE",
      threshold: 200,
      note: "Breakout",
    });

    const res = await POST(
      new Request("http://localhost/api/v1/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: " aapl ",
          condition: "ABOVE",
          threshold: "200",
          note: " Breakout ",
        }),
      }),
    );

    expect(prismaMock.priceAlert.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        symbol: "AAPL",
        condition: "ABOVE",
        threshold: 200,
        note: "Breakout",
      },
    });
    expect(res.status).toBe(201);
  });
});
