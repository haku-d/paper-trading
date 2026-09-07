import { randomUUID } from "crypto";
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";

type JsonValue = unknown;

const SECRET_KEY_PATTERN = /token|secret|password|authorization|api[_-]?key|credential|session|cookie/i;
const MAX_LABEL_LENGTH = 64;

export type EngineTelemetryEvent = {
  event: string;
  level: "debug" | "info" | "warn" | "error";
  correlationId: string;
  causationId?: string | null;
  accountId?: string | null;
  strategyVersionId?: string | null;
  jobType?: string | null;
  orderId?: string | null;
  tradeId?: string | null;
  reasonCode?: string | null;
  payload?: JsonValue;
  occurredAt: string;
};

type MetricName =
  | "pipeline.stage.count"
  | "data.stale.count"
  | "job.status.count"
  | "execution.order.count"
  | "risk.reservation.amount"
  | "reconciliation.issue.count"
  | "alert.testfire.count";

type MetricScope = "ENGINE" | "ACCOUNT" | "STRATEGY" | "BACKTEST";

type ObservabilityPrisma = Omit<typeof prisma, "engineMetric"> & {
  engineMetric: {
    create(args: unknown): Promise<{ id: string }>;
  };
};

function db(): ObservabilityPrisma {
  return prisma as unknown as ObservabilityPrisma;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof Decimal);
}

export function redactTelemetryPayload(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((item) => redactTelemetryPayload(item));
  if (!isPlainObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      SECRET_KEY_PATTERN.test(key) ? "[REDACTED]" : redactTelemetryPayload(nested),
    ]),
  );
}

export function createTelemetryContext(input: {
  correlationId?: string | null;
  causationId?: string | null;
} = {}): { correlationId: string; causationId: string | null } {
  return {
    correlationId: input.correlationId ?? randomUUID(),
    causationId: input.causationId ?? null,
  };
}

export function buildEngineTelemetryEvent(input: Omit<EngineTelemetryEvent, "occurredAt" | "payload"> & {
  payload?: JsonValue;
  occurredAt?: Date;
}): EngineTelemetryEvent {
  return {
    ...input,
    payload: redactTelemetryPayload(input.payload ?? {}),
    occurredAt: (input.occurredAt ?? new Date()).toISOString(),
  };
}

export function emitEngineTelemetryEvent(event: EngineTelemetryEvent): void {
  const message = JSON.stringify(event);
  if (event.level === "error") console.error(message);
  else if (event.level === "warn") console.warn(message);
  else if (event.level === "debug") console.debug(message);
  else console.info(message);
}

function boundedLabel(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_");
  return normalized.slice(0, MAX_LABEL_LENGTH) || "unknown";
}

export function boundedMetricTags(tags: Record<string, string | number | boolean | null | undefined>): Record<string, string> {
  const bounded: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags)) {
    if (value === undefined || value === null) continue;
    bounded[boundedLabel(key)] = boundedLabel(String(value));
  }
  return bounded;
}

export async function recordEngineMetric(input: {
  name: MetricName;
  value: Decimal | string | number;
  scope?: MetricScope;
  scopeId?: string | null;
  unit?: string | null;
  tags?: Record<string, string | number | boolean | null | undefined>;
  measuredAt?: Date;
}): Promise<{ id: string }> {
  return db().engineMetric.create({
    data: {
      scope: input.scope ?? "ENGINE",
      scopeId: input.scopeId ?? null,
      name: input.name,
      value: new Decimal(input.value),
      unit: input.unit ?? null,
      tags: boundedMetricTags(input.tags ?? {}),
      measuredAt: input.measuredAt ?? new Date(),
    },
    select: { id: true },
  } as never) as Promise<{ id: string }>;
}

export async function instrumentEngineOperation<T>(input: {
  event: string;
  correlationId: string;
  causationId?: string | null;
  accountId?: string | null;
  strategyVersionId?: string | null;
  metricName?: MetricName;
  metricTags?: Record<string, string | number | boolean | null | undefined>;
  operation: () => Promise<T>;
}): Promise<T> {
  const startedAt = Date.now();
  emitEngineTelemetryEvent(buildEngineTelemetryEvent({
    event: `${input.event}.started`,
    level: "info",
    correlationId: input.correlationId,
    causationId: input.causationId ?? null,
    accountId: input.accountId ?? null,
    strategyVersionId: input.strategyVersionId ?? null,
  }));

  try {
    const result = await input.operation();
    emitEngineTelemetryEvent(buildEngineTelemetryEvent({
      event: `${input.event}.completed`,
      level: "info",
      correlationId: input.correlationId,
      causationId: input.causationId ?? null,
      accountId: input.accountId ?? null,
      strategyVersionId: input.strategyVersionId ?? null,
      payload: { durationMs: Date.now() - startedAt },
    }));
    if (input.metricName) {
      await recordEngineMetric({
        name: input.metricName,
        value: 1,
        scope: input.accountId ? "ACCOUNT" : "ENGINE",
        scopeId: input.accountId ?? null,
        tags: { status: "success", ...(input.metricTags ?? {}) },
      });
    }
    return result;
  } catch (error) {
    emitEngineTelemetryEvent(buildEngineTelemetryEvent({
      event: `${input.event}.failed`,
      level: "error",
      correlationId: input.correlationId,
      causationId: input.causationId ?? null,
      accountId: input.accountId ?? null,
      strategyVersionId: input.strategyVersionId ?? null,
      payload: { durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : "unknown" },
    }));
    if (input.metricName) {
      await recordEngineMetric({
        name: input.metricName,
        value: 1,
        scope: input.accountId ? "ACCOUNT" : "ENGINE",
        scopeId: input.accountId ?? null,
        tags: { status: "failure", ...(input.metricTags ?? {}) },
      });
    }
    throw error;
  }
}
