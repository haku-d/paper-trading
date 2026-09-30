import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: prismaMock,
}));

import {
  getActiveWorkerHeartbeat,
  markWorkerStopped,
  recordWorkerHeartbeat,
} from "./worker-heartbeat";

const heartbeatRow = {
  id: "heartbeat-1",
  workerId: "worker-1",
  processId: 123,
  status: "running",
  startedAt: new Date("2026-09-30T12:59:00.000Z"),
  lastSeenAt: new Date("2026-09-30T13:00:00.000Z"),
  stoppedAt: null,
  config: { autonomousPaperEngine: true },
  lastError: null,
  createdAt: new Date("2026-09-30T12:59:00.000Z"),
  updatedAt: new Date("2026-09-30T13:00:00.000Z"),
};

describe("worker heartbeat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("upserts a running heartbeat", async () => {
    const now = new Date("2026-09-30T13:00:00.000Z");
    const startedAt = new Date("2026-09-30T12:59:00.000Z");
    prismaMock.$queryRaw.mockResolvedValue([heartbeatRow]);

    await expect(recordWorkerHeartbeat({
      workerId: "worker-1",
      processId: 123,
      startedAt,
      config: { autonomousPaperEngine: true },
      now,
    })).resolves.toEqual(heartbeatRow);

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("marks a worker stopped", async () => {
    const now = new Date("2026-09-30T13:00:00.000Z");
    prismaMock.$executeRaw.mockResolvedValue(1);

    await expect(markWorkerStopped({ workerId: "worker-1", now })).resolves.toBe(1);

    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("finds a fresh running heartbeat", async () => {
    const now = new Date("2026-09-30T13:00:00.000Z");
    prismaMock.$queryRaw.mockResolvedValue([heartbeatRow]);

    await expect(getActiveWorkerHeartbeat({ now, activeWindowMs: 30_000 })).resolves.toEqual(heartbeatRow);

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("returns null when no fresh running heartbeat exists", async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);

    await expect(getActiveWorkerHeartbeat()).resolves.toBeNull();
  });
});
