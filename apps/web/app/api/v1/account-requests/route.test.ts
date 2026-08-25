import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
    accountRequest: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import { POST } from "./route";

const prismaMock = prisma as unknown as {
  user: { findUnique: ReturnType<typeof vi.fn> };
  accountRequest: {
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

function jsonRequest(body: unknown, ip = "127.0.0.1") {
  return new Request("http://localhost/api/v1/account-requests", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/account-requests", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 400 for invalid json", async () => {
    const res = await POST(
      new Request("http://localhost/api/v1/account-requests", {
        method: "POST",
        headers: { "x-forwarded-for": "127.0.0.10" },
        body: "{bad",
      }),
    );

    expect(res.status).toBe(400);
  });

  it("returns 422 for invalid email", async () => {
    const res = await POST(jsonRequest({ email: "not-an-email" }, "127.0.0.11"));

    expect(res.status).toBe(422);
  });

  it("creates a pending request for a new email", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.accountRequest.findUnique.mockResolvedValue(null);
    prismaMock.accountRequest.create.mockResolvedValue({ id: "req-1" });

    const res = await POST(jsonRequest({ email: "USER@Example.COM" }, "127.0.0.12"));
    const body = await res.json();

    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { email: "user@example.com" },
      select: { id: true },
    });
    expect(prismaMock.accountRequest.create).toHaveBeenCalledWith({
      data: { email: "user@example.com" },
    });
    expect(res.status).toBe(202);
    expect(body.message).toContain("Request received");
  });

  it("resets a rejected existing request to pending", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.accountRequest.findUnique.mockResolvedValue({
      id: "req-1",
      status: "REJECTED",
    });

    const res = await POST(jsonRequest({ email: "user@example.com" }, "127.0.0.13"));

    expect(prismaMock.accountRequest.update).toHaveBeenCalledWith({
      where: { id: "req-1" },
      data: {
        status: "PENDING",
        reviewedAt: null,
      },
    });
    expect(res.status).toBe(202);
  });

  it("does not create a request when the user already exists", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1" });

    const res = await POST(jsonRequest({ email: "user@example.com" }, "127.0.0.14"));

    expect(prismaMock.accountRequest.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.accountRequest.create).not.toHaveBeenCalled();
    expect(res.status).toBe(202);
  });

  it("accepts a duplicate request race", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.accountRequest.findUnique.mockResolvedValue(null);
    prismaMock.accountRequest.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const res = await POST(jsonRequest({ email: "user@example.com" }, "127.0.0.15"));
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body.message).toContain("Request received");
  });
});
