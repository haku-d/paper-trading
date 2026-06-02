import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    priceAlert: {
      findFirst: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { DELETE, PATCH } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  priceAlert: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
};

const ctx = { params: Promise.resolve({ id: "alert-1" }) };

describe("/api/v1/alerts/:id", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await PATCH(
      new Request("http://localhost/api/v1/alerts/alert-1", {
        method: "PATCH",
        body: JSON.stringify({ triggered: false }),
      }),
      ctx,
    );

    expect(res.status).toBe(401);
  });

  it("returns 404 when alert is not owned by user", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.priceAlert.findFirst.mockResolvedValue(null);

    const res = await DELETE(
      new Request("http://localhost/api/v1/alerts/alert-1", {
        method: "DELETE",
      }),
      ctx,
    );

    expect(res.status).toBe(404);
  });

  it("resets triggered state", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.priceAlert.findFirst.mockResolvedValue({ id: "alert-1" });
    prismaMock.priceAlert.update.mockResolvedValue({
      id: "alert-1",
      triggered: false,
      triggeredAt: null,
    });

    const res = await PATCH(
      new Request("http://localhost/api/v1/alerts/alert-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ triggered: false }),
      }),
      ctx,
    );

    expect(prismaMock.priceAlert.update).toHaveBeenCalledWith({
      where: { id: "alert-1" },
      data: { triggered: false, triggeredAt: null },
    });
    expect(res.status).toBe(200);
  });

  it("deletes an owned alert", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.priceAlert.findFirst.mockResolvedValue({ id: "alert-1" });
    prismaMock.priceAlert.delete.mockResolvedValue({ id: "alert-1" });

    const res = await DELETE(
      new Request("http://localhost/api/v1/alerts/alert-1", {
        method: "DELETE",
      }),
      ctx,
    );

    expect(prismaMock.priceAlert.delete).toHaveBeenCalledWith({
      where: { id: "alert-1" },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });
});
