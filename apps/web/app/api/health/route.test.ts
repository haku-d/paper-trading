import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: vi.fn(),
  },
}));

import { GET } from "@/app/api/health/route";
import { prisma } from "@/lib/db";

const prismaMock = vi.mocked(prisma);

describe("GET /api/health", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns ok when the database check succeeds", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ result: 1 }] as never);

    const res = await GET();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status: "ok" });
  });

  it("returns 503 when the database check fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    prismaMock.$queryRaw.mockRejectedValue(new Error("database unavailable") as never);

    const res = await GET();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      status: "error",
      checks: { database: "unavailable" },
    });
    expect(errorSpy).toHaveBeenCalledWith(
      "[GET /api/health]",
      expect.any(Error),
    );

    errorSpy.mockRestore();
  });
});
