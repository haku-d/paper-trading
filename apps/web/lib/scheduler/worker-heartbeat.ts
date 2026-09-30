import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";

const DEFAULT_ACTIVE_WINDOW_MS = 30_000;

type WorkerHeartbeatRecord = {
  id: string;
  workerId: string;
  processId: number;
  status: string;
  startedAt: Date;
  lastSeenAt: Date;
  stoppedAt: Date | null;
  config: unknown;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type RawPrisma = {
  $queryRaw<T = unknown>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number>;
};

function db(): RawPrisma {
  return prisma as unknown as RawPrisma;
}

function activeSince(now = new Date(), activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS) {
  return new Date(now.getTime() - activeWindowMs);
}

function parseConfig(value: unknown) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function mapWorkerHeartbeat(row: WorkerHeartbeatRow): WorkerHeartbeatRecord {
  return {
    id: row.id,
    workerId: row.workerId,
    processId: row.processId,
    status: row.status,
    startedAt: row.startedAt,
    lastSeenAt: row.lastSeenAt,
    stoppedAt: row.stoppedAt,
    config: parseConfig(row.config),
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

type WorkerHeartbeatRow = {
  id: string;
  workerId: string;
  processId: number;
  status: string;
  startedAt: Date;
  lastSeenAt: Date;
  stoppedAt: Date | null;
  config: unknown;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export async function recordWorkerHeartbeat(input: {
  workerId: string;
  processId: number;
  startedAt: Date;
  config: Record<string, unknown>;
  now?: Date;
  lastError?: string | null;
}): Promise<WorkerHeartbeatRecord> {
  const now = input.now ?? new Date();
  const id = randomUUID();
  const configJson = JSON.stringify(input.config);
  const rows = await db().$queryRaw<WorkerHeartbeatRow[]>`
    INSERT INTO "worker_heartbeats" (
      "id",
      "workerId",
      "processId",
      "status",
      "startedAt",
      "lastSeenAt",
      "stoppedAt",
      "config",
      "lastError",
      "createdAt",
      "updatedAt"
    ) VALUES (
      ${id},
      ${input.workerId},
      ${input.processId},
      'running',
      ${input.startedAt},
      ${now},
      NULL,
      ${configJson}::jsonb,
      ${input.lastError ?? null},
      NOW(),
      NOW()
    )
    ON CONFLICT ("workerId") DO UPDATE SET
      "processId" = EXCLUDED."processId",
      "status" = 'running',
      "lastSeenAt" = EXCLUDED."lastSeenAt",
      "stoppedAt" = NULL,
      "config" = EXCLUDED."config",
      "lastError" = EXCLUDED."lastError",
      "updatedAt" = NOW()
    RETURNING
      "id",
      "workerId",
      "processId",
      "status",
      "startedAt",
      "lastSeenAt",
      "stoppedAt",
      "config",
      "lastError",
      "createdAt",
      "updatedAt"
  `;
  return mapWorkerHeartbeat(rows[0]);
}

export async function markWorkerStopped(input: {
  workerId: string;
  now?: Date;
  lastError?: string | null;
}): Promise<number> {
  const now = input.now ?? new Date();
  return db().$executeRaw`
    UPDATE "worker_heartbeats"
    SET
      "status" = 'stopped',
      "stoppedAt" = ${now},
      "lastSeenAt" = ${now},
      "lastError" = ${input.lastError ?? null},
      "updatedAt" = NOW()
    WHERE "workerId" = ${input.workerId}
  `;
}

export async function getActiveWorkerHeartbeat(input: {
  now?: Date;
  activeWindowMs?: number;
} = {}): Promise<WorkerHeartbeatRecord | null> {
  const now = input.now ?? new Date();
  const rows = await db().$queryRaw<WorkerHeartbeatRow[]>`
    SELECT
      "id",
      "workerId",
      "processId",
      "status",
      "startedAt",
      "lastSeenAt",
      "stoppedAt",
      "config",
      "lastError",
      "createdAt",
      "updatedAt"
    FROM "worker_heartbeats"
    WHERE "status" = 'running'
      AND "lastSeenAt" >= ${activeSince(now, input.activeWindowMs)}
    ORDER BY "lastSeenAt" DESC
    LIMIT 1
  `;
  return rows[0] ? mapWorkerHeartbeat(rows[0]) : null;
}
