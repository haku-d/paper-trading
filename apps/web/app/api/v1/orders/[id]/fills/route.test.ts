import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    order: {
      findFirst: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  order: {
    findFirst: ReturnType<typeof vi.fn>;
  };
};

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("GET /api/v1/orders/[id]/fills", () => {
  beforeEach(() => vi.clearAllMocks());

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
    await expect(res.json()).resolves.toEqual({ error: "Order not found" });
  });

  it("returns 403 when an API key has no read scope", async () => {
    authMock.mockResolvedValue({
      userId: "user-1",
      accountId: "acct-1",
      scopes: ["sandbox:write"],
      mode: "api_key",
    });

    const res = await GET(new Request("http://localhost"), ctx("ord-1"));

    expect(res.status).toBe(403);
    expect(prismaMock.order.findFirst).not.toHaveBeenCalled();
  });

  it("returns fills ordered by fill time", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.order.findFirst.mockResolvedValue({
      id: "ord-1",
      fills: [{ id: "f-1" }, { id: "f-2" }],
    });

    const res = await GET(new Request("http://localhost"), ctx("ord-1"));

    expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
      where: {
        id: "ord-1",
        account: { userId: "user-1", mode: { in: ["SANDBOX", "LIVE"] } },
      },
      include: { fills: { orderBy: { filledAt: "asc" } } },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      fills: [{ id: "f-1" }, { id: "f-2" }],
    });
  });

  it("constrains API-key reads to the pinned account and scoped mode", async () => {
    authMock.mockResolvedValue({
      userId: "user-1",
      accountId: "acct-1",
      scopes: ["sandbox:read"],
      mode: "api_key",
    });
    prismaMock.order.findFirst.mockResolvedValue({ id: "ord-1", fills: [] });

    const res = await GET(new Request("http://localhost"), ctx("ord-1"));

    expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
      where: {
        id: "ord-1",
        account: { userId: "user-1", id: "acct-1", mode: "SANDBOX" },
      },
      include: { fills: { orderBy: { filledAt: "asc" } } },
    });
    expect(res.status).toBe(200);
  });
});
