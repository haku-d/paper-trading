import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("bcryptjs", () => ({
  default: {
    hash: vi.fn(),
  },
}));

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    account: {
      create: vi.fn(),
    },
    watchlist: {
      create: vi.fn(),
    },
    accountRequest: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { POST } from "./route";

const authMock = auth as unknown as ReturnType<typeof vi.fn>;
const bcryptMock = bcrypt as unknown as {
  hash: ReturnType<typeof vi.fn>;
};
const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  user: {
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  account: {
    create: ReturnType<typeof vi.fn>;
  };
  watchlist: {
    create: ReturnType<typeof vi.fn>;
  };
  accountRequest: {
    findUnique: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

function jsonRequest(body: unknown) {
  return new Request(
    "http://localhost/api/v1/account-requests/req-1/approval",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function context() {
  return { params: Promise.resolve({ id: "req-1" }) };
}

const originalAdminEmail = process.env.ADMIN_EMAIL;

describe("POST /api/v1/account-requests/:id/approval", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_EMAIL = "admin@example.com";
    authMock.mockResolvedValue({
      user: { id: "admin-1", email: "admin@example.com" },
    } as never);
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.$transaction.mockImplementation(async (cb) =>
      cb({
        user: prismaMock.user,
        account: prismaMock.account,
        watchlist: prismaMock.watchlist,
        accountRequest: prismaMock.accountRequest,
      }),
    );
    prismaMock.accountRequest.findUnique.mockResolvedValue({
      id: "req-1",
      email: "user@example.com",
      status: "PENDING",
    });
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      name: null,
    });
    prismaMock.account.create.mockResolvedValue({
      id: "acct-1",
      name: "Paper Account",
      mode: "SANDBOX",
      currency: "USD",
      cashBalance: "25000.0000",
      initialBalance: "25000.0000",
    });
    prismaMock.watchlist.create.mockResolvedValue({ id: "watchlist-1" });
    prismaMock.accountRequest.update.mockResolvedValue({
      id: "req-1",
      email: "user@example.com",
      status: "APPROVED",
      reviewedAt: new Date("2024-01-01T00:00:00.000Z"),
      updatedAt: new Date("2024-01-01T00:00:00.000Z"),
    });
  });

  afterEach(() => {
    process.env.ADMIN_EMAIL = originalAdminEmail;
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin users", async () => {
    authMock.mockResolvedValue({
      user: { id: "user-1", email: "user@example.com" },
    } as never);

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(403);
  });

  it("returns 422 for invalid creation input", async () => {
    const res = await POST(
      jsonRequest({ password: "short", initialBalance: -1 }),
      context(),
    );

    expect(res.status).toBe(422);
    expect(bcryptMock.hash).not.toHaveBeenCalled();
  });

  it("creates a user, sandbox account, watchlist, and approves the request", async () => {
    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );
    const body = await res.json();

    expect(bcryptMock.hash).toHaveBeenCalledWith("password123", 12);
    expect(prismaMock.user.create).toHaveBeenCalledWith({
      data: {
        email: "user@example.com",
        passwordHash: "hashed-password",
      },
      select: { id: true, email: true, name: true },
    });
    expect(prismaMock.account.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        mode: "SANDBOX",
        name: "Paper Account",
        currency: "USD",
        cashBalance: "25000.0000",
        initialBalance: "25000.0000",
      },
      select: {
        id: true,
        name: true,
        mode: true,
        currency: true,
        cashBalance: true,
        initialBalance: true,
      },
    });
    expect(prismaMock.watchlist.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        name: "My Watchlist",
        isDefault: true,
      },
    });
    expect(prismaMock.accountRequest.update).toHaveBeenCalledWith({
      where: { id: "req-1" },
      data: expect.objectContaining({
        status: "APPROVED",
        note: "Account created manually by administrator.",
      }),
      select: {
        id: true,
        email: true,
        status: true,
        reviewedAt: true,
        updatedAt: true,
      },
    });
    expect(res.status).toBe(201);
    expect(body.user.email).toBe("user@example.com");
    expect(body.accountRequest.status).toBe("APPROVED");
  });

  it("returns 404 when the request does not exist", async () => {
    prismaMock.accountRequest.findUnique.mockResolvedValue(null);

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(404);
  });

  it("returns 409 when the request is already approved", async () => {
    prismaMock.accountRequest.findUnique.mockResolvedValue({
      id: "req-1",
      email: "user@example.com",
      status: "APPROVED",
    });

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(409);
  });

  it("returns 409 when the request is not pending", async () => {
    prismaMock.accountRequest.findUnique.mockResolvedValue({
      id: "req-1",
      email: "user@example.com",
      status: "REJECTED",
    });

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(409);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("returns 409 when a user with the request email already exists", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(409);
  });

  it("returns 409 for a duplicate creation race", async () => {
    prismaMock.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const res = await POST(
      jsonRequest({ password: "password123", initialBalance: 25000 }),
      context(),
    );

    expect(res.status).toBe(409);
  });
});
