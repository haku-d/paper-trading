import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    engineMetric: { create: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  boundedMetricTags,
  buildEngineTelemetryEvent,
  createTelemetryContext,
  emitEngineTelemetryEvent,
  instrumentEngineOperation,
  recordEngineMetric,
  redactTelemetryPayload,
} from "@/lib/trading-engine/observability";

const prismaMock = prisma as unknown as {
  engineMetric: { create: ReturnType<typeof vi.fn> };
};

describe("engine observability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.engineMetric.create.mockResolvedValue({ id: "metric-1" });
  });

  it("creates correlation context and preserves provided causation ids", () => {
    expect(createTelemetryContext({ correlationId: "corr-1", causationId: "job-1" })).toEqual({
      correlationId: "corr-1",
      causationId: "job-1",
    });
    expect(createTelemetryContext().correlationId).toHaveLength(36);
  });

  it("redacts secrets recursively before telemetry is emitted", () => {
    expect(redactTelemetryPayload({
      token: "abc",
      nested: { apiKey: "secret", safe: "ok" },
      list: [{ password: "pw" }],
    })).toEqual({
      token: "[REDACTED]",
      nested: { apiKey: "[REDACTED]", safe: "ok" },
      list: [{ password: "[REDACTED]" }],
    });
  });

  it("builds structured JSON events with redacted payloads and correlation ids", () => {
    expect(buildEngineTelemetryEvent({
      event: "engine.order.submitted",
      level: "info",
      correlationId: "corr-1",
      causationId: "job-1",
      accountId: "acct-1",
      payload: { authorization: "Bearer secret", status: "PENDING_NEW" },
      occurredAt: new Date("2026-09-08T14:00:00.000Z"),
    })).toEqual({
      event: "engine.order.submitted",
      level: "info",
      correlationId: "corr-1",
      causationId: "job-1",
      accountId: "acct-1",
      payload: { authorization: "[REDACTED]", status: "PENDING_NEW" },
      occurredAt: "2026-09-08T14:00:00.000Z",
    });
  });

  it("emits structured logs as JSON through the matching log level", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});

    emitEngineTelemetryEvent(buildEngineTelemetryEvent({ event: "engine.warn", level: "warn", correlationId: "corr-1" }));

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('"event":"engine.warn"'));
  });

  it("bounds metric label values and avoids unbounded raw labels", () => {
    expect(boundedMetricTags({
      "Reason Code": "ENGINE_UNPROTECTED_POSITION",
      rawUrl: "/api/v1/engine/journal?page=100&accountId=acct-very-long-value-that-should-not-be-a-label",
      skipped: null,
    })).toEqual({
      reason_code: "engine_unprotected_position",
      rawurl: "_api_v1_engine_journal_page_100_accountid_acct-very-long-value-t",
    });
  });

  it("records bounded engine metrics", async () => {
    await recordEngineMetric({
      name: "job.status.count",
      value: 1,
      scope: "ACCOUNT",
      scopeId: "acct-1",
      tags: { status: "completed", jobType: "reconcile:orders" },
      measuredAt: new Date("2026-09-08T14:00:00.000Z"),
    });

    expect(prismaMock.engineMetric.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        scope: "ACCOUNT",
        scopeId: "acct-1",
        name: "job.status.count",
        tags: { status: "completed", jobtype: "reconcile:orders" },
      }),
    }));
  });

  it("instruments successful and failed operations with telemetry and metrics", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(instrumentEngineOperation({
      event: "engine.job",
      correlationId: "corr-1",
      accountId: "acct-1",
      metricName: "job.status.count",
      operation: async () => "ok",
    })).resolves.toBe("ok");
    await expect(instrumentEngineOperation({
      event: "engine.job",
      correlationId: "corr-2",
      accountId: "acct-1",
      metricName: "job.status.count",
      operation: async () => { throw new Error("boom"); },
    })).rejects.toThrow("boom");

    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining("engine.job.completed"));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("engine.job.failed"));
    expect(prismaMock.engineMetric.create).toHaveBeenCalledTimes(2);
  });
});
