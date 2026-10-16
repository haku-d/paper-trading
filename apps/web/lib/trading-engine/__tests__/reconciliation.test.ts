import { Decimal } from "@prisma/client/runtime/library";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading-engine/durable-jobs", () => ({
  enqueueEngineJob: vi.fn(),
  enqueueOutboxEvent: vi.fn(),
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", () => ({
  findUnprotectedOpenTrades: vi.fn(),
}));

vi.mock("@/lib/trading-engine/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trading-engine/observability")>();
  return {
    ...actual,
    emitEngineTelemetryEvent: vi.fn(),
    recordEngineMetric: vi.fn(),
  };
});

import { enqueueEngineJob, enqueueOutboxEvent } from "@/lib/trading-engine/durable-jobs";
import { findUnprotectedOpenTrades } from "@/lib/trading-engine/trade-lifecycle";
import { emitEngineTelemetryEvent, recordEngineMetric } from "@/lib/trading-engine/observability";
import {
  enqueueReconciliationJobs,
  findBrokerDivergenceIssues,
  findDuplicateExecutionIssues,
  findHardLimitBreachIssues,
  findStaleEngineIssues,
  findUnprotectedPositionIssues,
  publishEngineAlert,
  testFireEngineAlerts,
} from "@/lib/trading-engine/reconciliation";

const enqueueJobMock = enqueueEngineJob as ReturnType<typeof vi.fn>;
const enqueueOutboxMock = enqueueOutboxEvent as ReturnType<typeof vi.fn>;
const unprotectedMock = findUnprotectedOpenTrades as ReturnType<typeof vi.fn>;
const emitMock = emitEngineTelemetryEvent as ReturnType<typeof vi.fn>;
const metricMock = recordEngineMetric as ReturnType<typeof vi.fn>;

const now = new Date("2026-09-08T14:00:00.000Z");

describe("engine reconciliation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enqueueJobMock.mockResolvedValue({ id: "job-1" });
    enqueueOutboxMock.mockResolvedValue({ id: "outbox-1" });
    metricMock.mockResolvedValue({ id: "metric-1" });
  });

  it("enqueues data, order, and position/risk reconciliation jobs idempotently", async () => {
    await enqueueReconciliationJobs({ accountId: "acct-1", sessionId: "session-1", now });

    expect(enqueueJobMock).toHaveBeenCalledTimes(3);
    expect(enqueueJobMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "reconcile:data",
      queue: "engine-reconciliation",
      idempotencyKey: "reconcile:data:acct-1:session-1",
    }));
    expect(enqueueJobMock).toHaveBeenCalledWith(expect.objectContaining({ type: "reconcile:orders" }));
    expect(enqueueJobMock).toHaveBeenCalledWith(expect.objectContaining({ type: "reconcile:positions-risk" }));
  });

  it("detects unprotected open trades as page-worthy issues", async () => {
    unprotectedMock.mockResolvedValue([{ tradeId: "trade-1", symbol: "SHOP.TO", unprotectedQty: "40.00000000" }]);

    await expect(findUnprotectedPositionIssues({ accountId: "acct-1" })).resolves.toEqual([{
      type: "UNPROTECTED_POSITION",
      severity: "page",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      tradeId: "trade-1",
      reasonCode: "ENGINE_UNPROTECTED_POSITION",
      message: "Open trade trade-1 has 40.00000000 shares without protective stop coverage",
      measured: { unprotectedQty: "40.00000000" },
    }]);
    expect(unprotectedMock).toHaveBeenCalledWith({ accountId: "acct-1", toleranceQty: 0 });
  });

  it("detects hard risk limit breaches", () => {
    expect(findHardLimitBreachIssues({
      accountId: "acct-1",
      openRiskAmount: "1100",
      openRiskLimit: "1000",
      dayRealizedPnl: "-1200",
      dailyLossLimit: "1000",
    }).map((issue) => issue.reasonCode)).toEqual([
      "ENGINE_OPEN_RISK_LIMIT_BREACH",
      "ENGINE_DAILY_LOSS_LIMIT_BREACH",
    ]);
  });

  it("detects duplicate execution by stable client order id", () => {
    expect(findDuplicateExecutionIssues({
      accountId: "acct-1",
      orders: [
        { id: "order-1", accountId: "acct-1", symbol: "SHOP.TO", clientOrderId: "client-1", externalOrderId: null, status: "OPEN", updatedAt: now },
        { id: "order-2", accountId: "acct-1", symbol: "SHOP.TO", clientOrderId: "client-1", externalOrderId: null, status: "OPEN", updatedAt: now },
      ],
    })).toEqual([expect.objectContaining({
      type: "DUPLICATE_EXECUTION",
      reasonCode: "ENGINE_DUPLICATE_CLIENT_ORDER_ID",
      measured: { clientOrderId: "client-1", duplicateCount: 2 },
    })]);
  });

  it("detects stale engine heartbeat and missing heartbeat", () => {
    expect(findStaleEngineIssues({ accountId: "acct-1", lastHeartbeatAt: null, now, maxAgeMs: 60_000 })[0].reasonCode)
      .toBe("ENGINE_HEARTBEAT_MISSING");
    expect(findStaleEngineIssues({ accountId: "acct-1", lastHeartbeatAt: new Date("2026-09-08T13:58:00.000Z"), now, maxAgeMs: 60_000 })[0].reasonCode)
      .toBe("ENGINE_HEARTBEAT_STALE");
    expect(findStaleEngineIssues({ accountId: "acct-1", lastHeartbeatAt: new Date("2026-09-08T13:59:30.000Z"), now, maxAgeMs: 60_000 }))
      .toEqual([]);
  });

  it("detects broker divergence between local and broker positions", () => {
    expect(findBrokerDivergenceIssues({
      accountId: "acct-1",
      localPositions: [{ id: "pos-1", accountId: "acct-1", symbol: "SHOP.TO", quantity: new Decimal("100") }],
      brokerPositions: [{ symbol: "SHOP.TO", quantity: "90" }],
    })).toEqual([expect.objectContaining({
      type: "BROKER_DIVERGENCE",
      reasonCode: "ENGINE_BROKER_POSITION_DIVERGENCE",
      measured: { localQty: "100.00000000", brokerQty: "90.00000000" },
    })]);
  });

  it("publishes actionable alert outbox events with runbook links and bounded metrics", async () => {
    await publishEngineAlert({
      issue: {
        type: "UNPROTECTED_POSITION",
        severity: "page",
        accountId: "acct-1",
        symbol: "SHOP.TO",
        tradeId: "trade-1",
        reasonCode: "ENGINE_UNPROTECTED_POSITION",
        message: "Position is unprotected",
        measured: { unprotectedQty: "40.00000000" },
      },
      correlationId: "corr-1",
      causationId: "job-1",
      now,
    });

    expect(emitMock).toHaveBeenCalledWith(expect.objectContaining({
      event: "engine.alert.published",
      level: "error",
      correlationId: "corr-1",
      causationId: "job-1",
      reasonCode: "ENGINE_UNPROTECTED_POSITION",
    }));
    expect(metricMock).toHaveBeenCalledWith(expect.objectContaining({
      name: "reconciliation.issue.count",
      tags: { issueType: "UNPROTECTED_POSITION", severity: "page", reasonCode: "ENGINE_UNPROTECTED_POSITION" },
    }));
    expect(enqueueOutboxMock).toHaveBeenCalledWith(expect.objectContaining({
      topic: "engine.alert.page",
      idempotencyKey: "alert:UNPROTECTED_POSITION:acct-1:SHOP.TO:trade-1:ENGINE_UNPROTECTED_POSITION",
      payload: expect.objectContaining({ runbookUrl: "/docs/runbooks/trading-engine-operations.md" }),
    }));
  });

  it("test-fires alerts and records a drill metric", async () => {
    await expect(testFireEngineAlerts({ accountId: "acct-1", correlationId: "corr-1", now })).resolves.toMatchObject({
      alertsPublished: 1,
      telemetry: { event: "engine.alert.testfire.completed", correlationId: "corr-1" },
    });

    expect(enqueueOutboxMock).toHaveBeenCalledWith(expect.objectContaining({ topic: "engine.alert.ticket" }));
    expect(metricMock).toHaveBeenCalledWith(expect.objectContaining({ name: "alert.testfire.count" }));
  });
});
