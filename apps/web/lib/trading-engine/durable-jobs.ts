import { prisma } from "@/lib/db";

type JsonValue = unknown;

type EngineJobRecord = {
  id: string;
  type: string;
  queue: string;
  payload: JsonValue;
  status: "PENDING" | "LEASED" | "COMPLETED" | "FAILED" | "DEAD_LETTER";
  idempotencyKey: string;
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  leasedBy: string | null;
  leaseExpiresAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
};

type EngineOutboxEventRecord = {
  id: string;
  topic: string;
  payload: JsonValue;
  status: "PENDING" | "PUBLISHED" | "FAILED" | "DEAD_LETTER";
  idempotencyKey: string;
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  lockedBy: string | null;
  lockExpiresAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
};

type ProviderExecutionEventRecord = {
  id: string;
  provider: string;
  providerEventId: string;
  orderId: string | null;
  externalOrderId: string | null;
  eventType: string;
  payload: JsonValue;
  receivedAt: Date;
  processedAt: Date | null;
};

type EngineJobModel = {
  upsert(args: unknown): Promise<EngineJobRecord>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

type EngineOutboxEventModel = {
  upsert(args: unknown): Promise<EngineOutboxEventRecord>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

type ProviderExecutionEventModel = {
  upsert(args: unknown): Promise<ProviderExecutionEventRecord>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

type DurablePrisma = typeof prisma & {
  engineJob: EngineJobModel;
  engineOutboxEvent: EngineOutboxEventModel;
  providerExecutionEvent: ProviderExecutionEventModel;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};

function db(): DurablePrisma {
  return prisma as DurablePrisma;
}

export async function enqueueEngineJob(input: {
  type: string;
  payload: JsonValue;
  idempotencyKey: string;
  queue?: string;
  priority?: number;
  runAt?: Date;
  maxAttempts?: number;
}): Promise<EngineJobRecord> {
  const now = new Date();
  return db().engineJob.upsert({
    where: { idempotencyKey: input.idempotencyKey },
    create: {
      type: input.type,
      queue: input.queue ?? "default",
      payload: input.payload,
      idempotencyKey: input.idempotencyKey,
      priority: input.priority ?? 0,
      runAt: input.runAt ?? now,
      maxAttempts: input.maxAttempts ?? 5,
    },
    update: {
      type: input.type,
      queue: input.queue ?? "default",
      payload: input.payload,
      priority: input.priority ?? 0,
      runAt: input.runAt ?? now,
      maxAttempts: input.maxAttempts ?? 5,
    },
  });
}

export async function leaseEngineJobs(input: {
  queue?: string;
  workerId: string;
  limit?: number;
  leaseMs?: number;
  now?: Date;
}): Promise<EngineJobRecord[]> {
  const queue = input.queue ?? "default";
  const limit = input.limit ?? 10;
  const now = input.now ?? new Date();
  const leaseExpiresAt = new Date(now.getTime() + (input.leaseMs ?? 60_000));

  return db().$queryRawUnsafe<EngineJobRecord[]>(
    `UPDATE "engine_jobs"
     SET "status" = 'LEASED',
         "leasedBy" = $1,
         "leaseExpiresAt" = $2,
         "attempts" = "attempts" + 1,
         "updatedAt" = $3
     WHERE "id" IN (
       SELECT "id"
       FROM "engine_jobs"
       WHERE "queue" = $4
         AND "runAt" <= $5
         AND "attempts" < "maxAttempts"
         AND (
           "status" IN ('PENDING', 'FAILED')
           OR ("status" = 'LEASED' AND "leaseExpiresAt" <= $6)
         )
       ORDER BY "priority" DESC, "runAt" ASC
       LIMIT $7
       FOR UPDATE SKIP LOCKED
     )
     RETURNING *`,
    input.workerId,
    leaseExpiresAt,
    now,
    queue,
    now,
    now,
    limit,
  );
}

export async function completeEngineJob(input: {
  jobId: string;
  workerId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const updated = await db().engineJob.updateMany({
    where: {
      id: input.jobId,
      status: "LEASED",
      leasedBy: input.workerId,
    },
    data: {
      status: "COMPLETED",
      completedAt: now,
      leaseExpiresAt: null,
      lastError: null,
    },
  });
  return updated.count === 1;
}

export async function failEngineJob(input: {
  jobId: string;
  workerId: string;
  error: string;
  retryAt?: Date;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await db().$queryRawUnsafe(
    `UPDATE "engine_jobs"
     SET "status" = CASE WHEN "attempts" >= "maxAttempts" THEN 'DEAD_LETTER'::"EngineJobStatus" ELSE 'FAILED'::"EngineJobStatus" END,
         "lastError" = $1,
         "runAt" = $2,
         "leasedBy" = NULL,
         "leaseExpiresAt" = NULL,
         "updatedAt" = $3
     WHERE "id" = $4
       AND "status" = 'LEASED'
       AND "leasedBy" = $5`,
    input.error,
    input.retryAt ?? now,
    now,
    input.jobId,
    input.workerId,
  );
}

export async function enqueueOutboxEvent(input: {
  topic: string;
  payload: JsonValue;
  idempotencyKey: string;
  runAt?: Date;
  maxAttempts?: number;
}): Promise<EngineOutboxEventRecord> {
  const now = new Date();
  return db().engineOutboxEvent.upsert({
    where: { idempotencyKey: input.idempotencyKey },
    create: {
      topic: input.topic,
      payload: input.payload,
      idempotencyKey: input.idempotencyKey,
      runAt: input.runAt ?? now,
      maxAttempts: input.maxAttempts ?? 5,
    },
    update: {
      topic: input.topic,
      payload: input.payload,
      runAt: input.runAt ?? now,
      maxAttempts: input.maxAttempts ?? 5,
    },
  });
}

export async function markOutboxEventPublished(input: {
  eventId: string;
  workerId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const updated = await db().engineOutboxEvent.updateMany({
    where: {
      id: input.eventId,
      status: { in: ["PENDING", "FAILED"] },
      OR: [{ lockedBy: input.workerId }, { lockedBy: null }],
    },
    data: {
      status: "PUBLISHED",
      publishedAt: now,
      lockedBy: null,
      lockExpiresAt: null,
      lastError: null,
    },
  });
  return updated.count === 1;
}

export async function recordProviderExecutionEvent(input: {
  provider: string;
  providerEventId: string;
  eventType: string;
  payload: JsonValue;
  orderId?: string | null;
  externalOrderId?: string | null;
  receivedAt?: Date;
}): Promise<ProviderExecutionEventRecord> {
  return db().providerExecutionEvent.upsert({
    where: {
      provider_providerEventId: {
        provider: input.provider,
        providerEventId: input.providerEventId,
      },
    },
    create: {
      provider: input.provider,
      providerEventId: input.providerEventId,
      eventType: input.eventType,
      payload: input.payload,
      orderId: input.orderId ?? null,
      externalOrderId: input.externalOrderId ?? null,
      receivedAt: input.receivedAt ?? new Date(),
    },
    update: {},
  });
}

export async function markProviderExecutionEventProcessed(input: {
  provider: string;
  providerEventId: string;
  now?: Date;
}): Promise<boolean> {
  const updated = await db().providerExecutionEvent.updateMany({
    where: {
      provider: input.provider,
      providerEventId: input.providerEventId,
      processedAt: null,
    },
    data: { processedAt: input.now ?? new Date() },
  });
  return updated.count === 1;
}
