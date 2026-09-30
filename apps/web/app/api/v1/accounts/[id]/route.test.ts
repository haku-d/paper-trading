import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { PATCH } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

function request(body: unknown): Request {
  return new Request("http://localhost/api/v1/accounts/acct-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("PATCH /api/v1/accounts/[id]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not let an API key pinned to one account update another account id", async () => {
    authMock.mockResolvedValue({
      userId: "user-1",
      accountId: "acct-pinned",
      scopes: ["sandbox:write"],
      mode: "api_key",
    });

    const res = await PATCH(request({ name: "Renamed" }), ctx("acct-other"));

    expect(res.status).toBe(404);
    expect(prismaMock.account.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.account.update).not.toHaveBeenCalled();
  });

  it("updates an accessible sandbox account", async () => {
    authMock.mockResolvedValue({
      userId: "user-1",
      accountId: "acct-1",
      scopes: ["sandbox:write"],
      mode: "api_key",
    });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.account.update.mockResolvedValue({ id: "acct-1", name: "Renamed", currency: "CAD" });

    const res = await PATCH(request({ name: "Renamed", currency: "CAD" }), ctx("acct-1"));

    expect(res.status).toBe(200);
    expect(prismaMock.account.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", id: "acct-1", mode: "SANDBOX", active: true },
    });
    expect(prismaMock.account.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "acct-1" },
      data: { name: "Renamed", currency: "CAD" },
    }));
  });
});
