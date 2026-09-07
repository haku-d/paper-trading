import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
};

describe("GET /api/v1/accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/accounts"));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(prismaMock.account.findMany).not.toHaveBeenCalled();
  });

  it("returns active user accounts in createdAt order", async () => {
    authMock.mockResolvedValue({
      userId: "user-1",
      scopes: ["sandbox:read"],
      mode: "session",
    });
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-1", name: "Sandbox" },
      { id: "acct-2", name: "Paper" },
    ]);

    const res = await GET(new Request("http://localhost/api/v1/accounts"));

    expect(res.status).toBe(200);
    expect(prismaMock.account.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", mode: { in: ["SANDBOX", "LIVE"] }, active: true },
      select: {
        id: true,
        mode: true,
        name: true,
        currency: true,
        cashBalance: true,
        initialBalance: true,
        slippageBps: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
    await expect(res.json()).resolves.toEqual({
      accounts: [
        { id: "acct-1", name: "Sandbox" },
        { id: "acct-2", name: "Paper" },
      ],
    });
  });
});
