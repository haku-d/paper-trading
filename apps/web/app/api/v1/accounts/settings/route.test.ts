import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { GET, PATCH } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

describe("GET /api/v1/accounts/settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET();

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 404 when sandbox account does not exist", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.account.findFirst.mockResolvedValue(null);

    const res = await GET();

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: "Sandbox account not found",
    });
  });

  it("returns settings and coerces decimal fields to number", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.account.findFirst.mockResolvedValue({
      id: "acct-1",
      name: "Sandbox",
      slippageBps: 15,
      initialBalance: { toString: () => "10000" },
      cashBalance: { toString: () => "9950.25" },
    });

    const res = await GET();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      settings: {
        id: "acct-1",
        name: "Sandbox",
        slippageBps: 15,
        initialBalance: 10000,
        cashBalance: 9950.25,
      },
    });
  });
});

describe("PATCH /api/v1/accounts/settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await PATCH(new Request("http://localhost/api/v1/accounts/settings"));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 400 for invalid json body", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });

    const res = await PATCH(
      new Request("http://localhost/api/v1/accounts/settings", {
        method: "PATCH",
        body: "{not-json",
      }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("returns 422 when validation fails", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });

    const res = await PATCH(
      new Request("http://localhost/api/v1/accounts/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slippageBps: -1 }),
      }),
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
    expect(body.details).toBeDefined();
  });

  it("returns 400 when no fields are provided", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });

    const res = await PATCH(
      new Request("http://localhost/api/v1/accounts/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "No fields to update" });
  });

  it("returns 404 when sandbox account does not exist", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.account.findFirst.mockResolvedValue(null);

    const res = await PATCH(
      new Request("http://localhost/api/v1/accounts/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "New Name" }),
      }),
    );

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: "Sandbox account not found",
    });
  });

  it("updates and returns settings", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.account.update.mockResolvedValue({
      id: "acct-1",
      name: "Updated",
      slippageBps: 20,
      initialBalance: { toString: () => "12000" },
      cashBalance: { toString: () => "11800.5" },
    });

    const res = await PATCH(
      new Request("http://localhost/api/v1/accounts/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Updated", slippageBps: 20 }),
      }),
    );

    expect(prismaMock.account.update).toHaveBeenCalledWith({
      where: { id: "acct-1" },
      data: { name: "Updated", slippageBps: 20 },
      select: {
        id: true,
        name: true,
        slippageBps: true,
        initialBalance: true,
        cashBalance: true,
      },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      settings: {
        id: "acct-1",
        name: "Updated",
        slippageBps: 20,
        initialBalance: 12000,
        cashBalance: 11800.5,
      },
    });
  });
});
