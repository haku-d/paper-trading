import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    equitySnapshot: { findMany: vi.fn() },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: { findFirst: ReturnType<typeof vi.fn> };
  equitySnapshot: { findMany: ReturnType<typeof vi.fn> };
};

describe("GET /api/v1/portfolio/history", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const req = new NextRequest("http://localhost/api/v1/portfolio/history");
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("returns empty snapshots when sandbox account does not exist", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue(null);
    const req = new NextRequest("http://localhost/api/v1/portfolio/history");
    const res = await GET(req);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ snapshots: [] });
  });

  it("uses start date filter for bounded periods and maps numeric payload", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.equitySnapshot.findMany.mockResolvedValue([
      {
        equity: 10100,
        cash: 5000,
        marketValue: 5100,
        snapshotAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    const req = new NextRequest("http://localhost/api/v1/portfolio/history?period=1w");
    const res = await GET(req);
    const body = await res.json();

    expect(prismaMock.equitySnapshot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          accountId: "acct-1",
          snapshotAt: { gte: expect.any(Date) },
        }),
      }),
    );
    expect(body).toEqual({
      snapshots: [
        {
          equity: 10100,
          cash: 5000,
          marketValue: 5100,
          snapshotAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("uses unbounded account filter for period=all", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.equitySnapshot.findMany.mockResolvedValue([]);

    const req = new NextRequest("http://localhost/api/v1/portfolio/history?period=all");
    const res = await GET(req);

    expect(prismaMock.equitySnapshot.findMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1" },
      orderBy: { snapshotAt: "asc" },
    });
    expect(res.status).toBe(200);
  });
});
