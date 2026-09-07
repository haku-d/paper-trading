import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRawUnsafe: vi.fn(),
    engineJob: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    engineOutboxEvent: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    providerExecutionEvent: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import {
  completeEngineJob,
  enqueueEngineJob,
  enqueueOutboxEvent,
  failEngineJob,
  leaseEngineJobs,
  markOutboxEventPublished,
  markProviderExecutionEventProcessed,
  recordProviderExecutionEvent,
} from "@/lib/trading-engine/durable-jobs";

const prismaMock = prisma as unknown as {
  $queryRawUnsafe: ReturnType<typeof vi.fn>;
  engineJob: {
    upsert: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  engineOutboxEvent: {
    upsert: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  providerExecutionEvent: {
    upsert: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};

const now = new Date("2026-09-06T14:00:00.000Z");

describe("durable engine jobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enqueues jobs idempotently by idempotency key", async () => {
    prismaMock.engineJob.upsert.mockResolvedValue({ id: "job-1" });

    await enqueueEngineJob({
      type: "order.dispatch",
      queue: "execution",
      payload: { orderId: "order-1" },
      idempotencyKey: "order.dispatch:order-1",
      priority: 10,
      runAt: now,
      maxAttempts: 3,
    });

    expect(prismaMock.engineJob.upsert).toHaveBeenCalledWith({
      where: { idempotencyKey: "order.dispatch:order-1" },
      create: expect.objectContaining({
        type: "order.dispatch",
        queue: "execution",
        payload: { orderId: "order-1" },
        idempotencyKey: "order.dispatch:order-1",
        priority: 10,
        runAt: now,
        maxAttempts: 3,
      }),
      update: expect.objectContaining({
        type: "order.dispatch",
        queue: "execution",
        payload: { orderId: "order-1" },
        priority: 10,
        runAt: now,
        maxAttempts: 3,
      }),
    });
  });

  it("leases due jobs atomically with SKIP LOCKED and lease expiry", async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ id: "job-1" }]);

    const jobs = await leaseEngineJobs({
      queue: "execution",
      workerId: "worker-1",
      limit: 5,
      leaseMs: 30_000,
      now,
    });

    expect(jobs).toEqual([{ id: "job-1" }]);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining("FOR UPDATE SKIP LOCKED"),
      "worker-1",
      new Date("2026-09-06T14:00:30.000Z"),
      now,
      "execution",
      now,
      now,
      5,
    );
  });

  it("completes only jobs leased by the same worker", async () => {
    prismaMock.engineJob.updateMany.mockResolvedValue({ count: 1 });

    const completed = await completeEngineJob({ jobId: "job-1", workerId: "worker-1", now });

    expect(completed).toBe(true);
    expect(prismaMock.engineJob.updateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "LEASED", leasedBy: "worker-1" },
      data: {
        status: "COMPLETED",
        completedAt: now,
        leaseExpiresAt: null,
        lastError: null,
      },
    });
  });

  it("uses database-side retry versus dead-letter transition on failure", async () => {
    await failEngineJob({
      jobId: "job-1",
      workerId: "worker-1",
      error: "boom",
      retryAt: new Date("2026-09-06T14:01:00.000Z"),
      now,
    });

    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining("DEAD_LETTER"),
      "boom",
      new Date("2026-09-06T14:01:00.000Z"),
      now,
      "job-1",
      "worker-1",
    );
  });
});

describe("engine outbox events", () => {
  beforeEach(() => vi.clearAllMocks());

  it("enqueues outbox events idempotently", async () => {
    prismaMock.engineOutboxEvent.upsert.mockResolvedValue({ id: "event-1" });

    await enqueueOutboxEvent({
      topic: "trade.activity",
      payload: { analysisId: "analysis-1" },
      idempotencyKey: "trade.activity:analysis-1",
      runAt: now,
    });

    expect(prismaMock.engineOutboxEvent.upsert).toHaveBeenCalledWith({
      where: { idempotencyKey: "trade.activity:analysis-1" },
      create: expect.objectContaining({
        topic: "trade.activity",
        payload: { analysisId: "analysis-1" },
        idempotencyKey: "trade.activity:analysis-1",
        runAt: now,
      }),
      update: expect.objectContaining({
        topic: "trade.activity",
        payload: { analysisId: "analysis-1" },
        runAt: now,
      }),
    });
  });

  it("publishes only claimable or worker-locked outbox events", async () => {
    prismaMock.engineOutboxEvent.updateMany.mockResolvedValue({ count: 1 });

    const published = await markOutboxEventPublished({ eventId: "event-1", workerId: "worker-1", now });

    expect(published).toBe(true);
    expect(prismaMock.engineOutboxEvent.updateMany).toHaveBeenCalledWith({
      where: {
        id: "event-1",
        status: { in: ["PENDING", "FAILED"] },
        OR: [{ lockedBy: "worker-1" }, { lockedBy: null }],
      },
      data: {
        status: "PUBLISHED",
        publishedAt: now,
        lockedBy: null,
        lockExpiresAt: null,
        lastError: null,
      },
    });
  });
});

describe("provider execution events", () => {
  beforeEach(() => vi.clearAllMocks());

  it("records provider events idempotently by provider event id", async () => {
    prismaMock.providerExecutionEvent.upsert.mockResolvedValue({ id: "provider-event-1" });

    await recordProviderExecutionEvent({
      provider: "snaptrade",
      providerEventId: "snaptrade:broker-1:ORDER_EXECUTED:FILLED",
      eventType: "ORDER_EXECUTED",
      externalOrderId: "broker-1",
      orderId: "order-1",
      payload: { status: "FILLED" },
      receivedAt: now,
    });

    expect(prismaMock.providerExecutionEvent.upsert).toHaveBeenCalledWith({
      where: {
        provider_providerEventId: {
          provider: "snaptrade",
          providerEventId: "snaptrade:broker-1:ORDER_EXECUTED:FILLED",
        },
      },
      create: {
        provider: "snaptrade",
        providerEventId: "snaptrade:broker-1:ORDER_EXECUTED:FILLED",
        eventType: "ORDER_EXECUTED",
        payload: { status: "FILLED" },
        orderId: "order-1",
        externalOrderId: "broker-1",
        receivedAt: now,
      },
      update: {},
    });
  });

  it("marks provider events processed exactly once", async () => {
    prismaMock.providerExecutionEvent.updateMany.mockResolvedValue({ count: 1 });

    const processed = await markProviderExecutionEventProcessed({
      provider: "snaptrade",
      providerEventId: "event-1",
      now,
    });

    expect(processed).toBe(true);
    expect(prismaMock.providerExecutionEvent.updateMany).toHaveBeenCalledWith({
      where: {
        provider: "snaptrade",
        providerEventId: "event-1",
        processedAt: null,
      },
      data: { processedAt: now },
    });
  });
});
