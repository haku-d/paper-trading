import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  enqueueEngineJob,
  leaseEngineJobs,
  markProviderExecutionEventProcessed,
  recordProviderExecutionEvent,
} from "@/lib/trading-engine/durable-jobs";

type IntegrationPrisma = typeof prisma & {
  engineJob: {
    deleteMany(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<Array<{ status: string; leasedBy: string | null; attempts: number }>>;
  };
  providerExecutionEvent: {
    deleteMany(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<Array<{ processedAt: Date | null }>>;
  };
};

const db = prisma as IntegrationPrisma;
const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION_TESTS === "1";
const describePostgres = runPostgresIntegration ? describe : describe.skip;
const testRunId = `durable-postgres-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const queue = `${testRunId}:execution`;
const now = new Date("2026-09-06T14:00:00.000Z");

async function cleanup(): Promise<void> {
  await db.providerExecutionEvent.deleteMany({
    where: {
      provider: "durable-postgres-test",
      providerEventId: { startsWith: testRunId },
    },
  });
  await db.engineJob.deleteMany({
    where: { idempotencyKey: { startsWith: testRunId } },
  });
}

describePostgres("durable engine jobs against real PostgreSQL", () => {
  beforeEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    if (!runPostgresIntegration) return;
    await cleanup();
    await prisma.$disconnect();
  });

  it("leases due jobs concurrently without duplicate claims", async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, index) => enqueueEngineJob({
        type: "order.dispatch",
        queue,
        payload: { orderId: `order-${index}` },
        idempotencyKey: `${testRunId}:lease:${index}`,
        priority: index,
        runAt: now,
        maxAttempts: 3,
      })),
    );

    const batches = await Promise.all(
      Array.from({ length: 4 }, (_, index) => leaseEngineJobs({
        queue,
        workerId: `worker-${index}`,
        limit: 3,
        leaseMs: 60_000,
        now,
      })),
    );

    const leasedJobs = batches.flat();
    const leasedIds = new Set(leasedJobs.map((job) => job.id));

    expect(leasedJobs).toHaveLength(10);
    expect(leasedIds.size).toBe(10);

    const persistedJobs = await db.engineJob.findMany({
      where: { idempotencyKey: { startsWith: `${testRunId}:lease:` } },
      select: { status: true, leasedBy: true, attempts: true },
    });

    expect(persistedJobs).toHaveLength(10);
    expect(persistedJobs.every((job) => job.status === "LEASED")).toBe(true);
    expect(persistedJobs.every((job) => job.leasedBy?.startsWith("worker-") && job.attempts === 1)).toBe(true);
  });

  it("recovers leased work after lease expiry without stealing an active lease", async () => {
    await enqueueEngineJob({
      type: "order.dispatch",
      queue,
      payload: { orderId: "restart-order" },
      idempotencyKey: `${testRunId}:restart:order`,
      runAt: now,
      maxAttempts: 3,
    });

    const firstLease = await leaseEngineJobs({
      queue,
      workerId: "worker-before-restart",
      limit: 1,
      leaseMs: 1_000,
      now,
    });
    expect(firstLease).toHaveLength(1);

    const activeLeaseAttempt = await leaseEngineJobs({
      queue,
      workerId: "worker-during-active-lease",
      limit: 1,
      leaseMs: 1_000,
      now,
    });
    expect(activeLeaseAttempt).toHaveLength(0);

    const recoveredLease = await leaseEngineJobs({
      queue,
      workerId: "worker-after-restart",
      limit: 1,
      leaseMs: 1_000,
      now: new Date("2026-09-06T14:00:01.001Z"),
    });

    expect(recoveredLease).toHaveLength(1);
    expect(recoveredLease[0]?.id).toBe(firstLease[0]?.id);
    expect(recoveredLease[0]?.leasedBy).toBe("worker-after-restart");
    expect(recoveredLease[0]?.attempts).toBe(2);
  });

  it("marks duplicate provider execution events processed exactly once under concurrency", async () => {
    const providerEventId = `${testRunId}:provider-event`;

    await Promise.all([
      recordProviderExecutionEvent({
        provider: "durable-postgres-test",
        providerEventId,
        eventType: "ORDER_EXECUTED",
        payload: { status: "FILLED" },
        externalOrderId: "external-order-1",
        receivedAt: now,
      }),
      recordProviderExecutionEvent({
        provider: "durable-postgres-test",
        providerEventId,
        eventType: "ORDER_EXECUTED",
        payload: { status: "FILLED" },
        externalOrderId: "external-order-1",
        receivedAt: now,
      }),
    ]);

    const processedResults = await Promise.all([
      markProviderExecutionEventProcessed({
        provider: "durable-postgres-test",
        providerEventId,
        now,
      }),
      markProviderExecutionEventProcessed({
        provider: "durable-postgres-test",
        providerEventId,
        now,
      }),
    ]);

    expect(processedResults.filter(Boolean)).toHaveLength(1);

    const persistedEvents = await db.providerExecutionEvent.findMany({
      where: { provider: "durable-postgres-test", providerEventId },
      select: { processedAt: true },
    });

    expect(persistedEvents).toHaveLength(1);
    expect(persistedEvents[0]?.processedAt?.toISOString()).toBe(now.toISOString());
  });
});
