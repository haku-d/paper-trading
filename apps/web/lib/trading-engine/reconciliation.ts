import { Decimal } from "@prisma/client/runtime/library";
import { enqueueEngineJob, enqueueOutboxEvent } from "./durable-jobs";
import { findUnprotectedOpenTrades } from "./trade-lifecycle";
import {
  buildEngineTelemetryEvent,
  emitEngineTelemetryEvent,
  recordEngineMetric,
  type EngineTelemetryEvent,
} from "./observability";

type JsonValue = unknown;

export type ReconciliationIssueType =
  | "UNPROTECTED_POSITION"
  | "HARD_LIMIT_BREACH"
  | "DUPLICATE_EXECUTION"
  | "STALE_ENGINE"
  | "BROKER_DIVERGENCE";

export type ReconciliationIssue = {
  type: ReconciliationIssueType;
  severity: "ticket" | "page";
  accountId: string;
  symbol?: string | null;
  tradeId?: string | null;
  orderId?: string | null;
  reasonCode: string;
  message: string;
  measured: Record<string, string | number | boolean | null>;
};

type OrderRow = {
  id: string;
  accountId: string;
  symbol: string;
  clientOrderId: string;
  externalOrderId: string | null;
  status: string;
  updatedAt: Date;
};

type PositionRow = {
  id: string;
  accountId: string;
  symbol: string;
  quantity: Decimal;
};

function issueMetricTags(issue: ReconciliationIssue) {
  return { issueType: issue.type, severity: issue.severity, reasonCode: issue.reasonCode };
}

function stableIssueKey(issue: ReconciliationIssue): string {
  return [issue.type, issue.accountId, issue.symbol ?? "none", issue.tradeId ?? issue.orderId ?? "none", issue.reasonCode]
    .join(":")
    .replace(/[^A-Za-z0-9_.:-]/g, "_");
}

export async function enqueueReconciliationJobs(input: { accountId: string; sessionId: string; now?: Date }) {
  const now = input.now ?? new Date();
  return Promise.all([
    enqueueEngineJob({
      type: "reconcile:data",
      queue: "engine-reconciliation",
      payload: { accountId: input.accountId, sessionId: input.sessionId, requestedAt: now.toISOString() },
      idempotencyKey: `reconcile:data:${input.accountId}:${input.sessionId}`,
    }),
    enqueueEngineJob({
      type: "reconcile:orders",
      queue: "engine-reconciliation",
      payload: { accountId: input.accountId, sessionId: input.sessionId, requestedAt: now.toISOString() },
      idempotencyKey: `reconcile:orders:${input.accountId}:${input.sessionId}`,
    }),
    enqueueEngineJob({
      type: "reconcile:positions-risk",
      queue: "engine-reconciliation",
      payload: { accountId: input.accountId, sessionId: input.sessionId, requestedAt: now.toISOString() },
      idempotencyKey: `reconcile:positions-risk:${input.accountId}:${input.sessionId}`,
    }),
  ]);
}

export async function publishEngineAlert(input: {
  issue: ReconciliationIssue;
  correlationId: string;
  causationId?: string | null;
  runbookUrl?: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const payload = {
    issue: input.issue,
    correlationId: input.correlationId,
    causationId: input.causationId ?? null,
    runbookUrl: input.runbookUrl ?? "/docs/runbooks/trading-engine-operations.md",
    occurredAt: now.toISOString(),
  };

  emitEngineTelemetryEvent(buildEngineTelemetryEvent({
    event: "engine.alert.published",
    level: input.issue.severity === "page" ? "error" : "warn",
    correlationId: input.correlationId,
    causationId: input.causationId ?? null,
    accountId: input.issue.accountId,
    tradeId: input.issue.tradeId ?? null,
    orderId: input.issue.orderId ?? null,
    reasonCode: input.issue.reasonCode,
    payload,
    occurredAt: now,
  }));

  await recordEngineMetric({
    name: "reconciliation.issue.count",
    value: 1,
    scope: "ACCOUNT",
    scopeId: input.issue.accountId,
    tags: issueMetricTags(input.issue),
    measuredAt: now,
  });

  return enqueueOutboxEvent({
    topic: `engine.alert.${input.issue.severity}`,
    payload,
    idempotencyKey: `alert:${stableIssueKey(input.issue)}`,
    runAt: now,
  });
}

export async function findUnprotectedPositionIssues(input: {
  accountId: string;
  toleranceQty?: Decimal | string | number;
}): Promise<ReconciliationIssue[]> {
  const rows = await findUnprotectedOpenTrades({
    accountId: input.accountId,
    toleranceQty: input.toleranceQty ?? 0,
  });
  return rows.map((row) => ({
    type: "UNPROTECTED_POSITION",
    severity: "page",
    accountId: input.accountId,
    symbol: row.symbol,
    tradeId: row.tradeId,
    reasonCode: "ENGINE_UNPROTECTED_POSITION",
    message: `Open trade ${row.tradeId} has ${row.unprotectedQty} shares without protective stop coverage`,
    measured: { unprotectedQty: row.unprotectedQty },
  }));
}

export function findHardLimitBreachIssues(input: {
  accountId: string;
  openRiskAmount: Decimal | string | number;
  openRiskLimit: Decimal | string | number;
  dayRealizedPnl: Decimal | string | number;
  dailyLossLimit: Decimal | string | number;
}): ReconciliationIssue[] {
  const issues: ReconciliationIssue[] = [];
  const openRiskAmount = new Decimal(input.openRiskAmount);
  const openRiskLimit = new Decimal(input.openRiskLimit);
  const dayRealizedPnl = new Decimal(input.dayRealizedPnl);
  const dailyLossLimit = new Decimal(input.dailyLossLimit);

  if (openRiskAmount.gt(openRiskLimit)) {
    issues.push({
      type: "HARD_LIMIT_BREACH",
      severity: "page",
      accountId: input.accountId,
      reasonCode: "ENGINE_OPEN_RISK_LIMIT_BREACH",
      message: "Open risk exceeds configured hard limit",
      measured: { openRiskAmount: openRiskAmount.toFixed(4), openRiskLimit: openRiskLimit.toFixed(4) },
    });
  }
  if (dayRealizedPnl.lt(0) && dayRealizedPnl.abs().gt(dailyLossLimit)) {
    issues.push({
      type: "HARD_LIMIT_BREACH",
      severity: "page",
      accountId: input.accountId,
      reasonCode: "ENGINE_DAILY_LOSS_LIMIT_BREACH",
      message: "Daily realized loss exceeds configured hard limit",
      measured: { dayRealizedPnl: dayRealizedPnl.toFixed(4), dailyLossLimit: dailyLossLimit.toFixed(4) },
    });
  }
  return issues;
}

export function findDuplicateExecutionIssues(input: { accountId: string; orders: OrderRow[] }): ReconciliationIssue[] {
  const byClientId = new Map<string, OrderRow[]>();
  for (const order of input.orders) {
    byClientId.set(order.clientOrderId, [...(byClientId.get(order.clientOrderId) ?? []), order]);
  }

  return [...byClientId.entries()]
    .filter(([, orders]) => orders.length > 1)
    .map(([clientOrderId, orders]) => ({
      type: "DUPLICATE_EXECUTION",
      severity: "page",
      accountId: input.accountId,
      symbol: orders[0]?.symbol ?? null,
      orderId: orders[0]?.id ?? null,
      reasonCode: "ENGINE_DUPLICATE_CLIENT_ORDER_ID",
      message: `Duplicate execution detected for client order id ${clientOrderId}`,
      measured: { clientOrderId, duplicateCount: orders.length },
    }));
}

export function findStaleEngineIssues(input: {
  accountId: string;
  lastHeartbeatAt: Date | null;
  now: Date;
  maxAgeMs: number;
}): ReconciliationIssue[] {
  if (!input.lastHeartbeatAt) {
    return [{
      type: "STALE_ENGINE",
      severity: "ticket",
      accountId: input.accountId,
      reasonCode: "ENGINE_HEARTBEAT_MISSING",
      message: "Engine heartbeat is missing",
      measured: { maxAgeMs: input.maxAgeMs },
    }];
  }
  const ageMs = input.now.getTime() - input.lastHeartbeatAt.getTime();
  if (ageMs <= input.maxAgeMs) return [];
  return [{
    type: "STALE_ENGINE",
    severity: "ticket",
    accountId: input.accountId,
    reasonCode: "ENGINE_HEARTBEAT_STALE",
    message: "Engine heartbeat is stale",
    measured: { ageMs, maxAgeMs: input.maxAgeMs },
  }];
}

export function findBrokerDivergenceIssues(input: {
  accountId: string;
  localPositions: PositionRow[];
  brokerPositions: Array<{ symbol: string; quantity: Decimal | string | number }>;
}): ReconciliationIssue[] {
  const brokerQty = new Map(input.brokerPositions.map((position) => [position.symbol, new Decimal(position.quantity)]));
  return input.localPositions.flatMap((local) => {
    const remoteQty = brokerQty.get(local.symbol) ?? new Decimal(0);
    if (new Decimal(local.quantity).equals(remoteQty)) return [];
    return [{
      type: "BROKER_DIVERGENCE" as const,
      severity: "page" as const,
      accountId: input.accountId,
      symbol: local.symbol,
      reasonCode: "ENGINE_BROKER_POSITION_DIVERGENCE",
      message: `Local and broker position quantities differ for ${local.symbol}`,
      measured: { localQty: local.quantity.toFixed(8), brokerQty: remoteQty.toFixed(8) },
    }];
  });
}

export async function testFireEngineAlerts(input: {
  accountId: string;
  correlationId: string;
  now?: Date;
}): Promise<{ alertsPublished: number; telemetry: EngineTelemetryEvent }> {
  const now = input.now ?? new Date();
  const issue: ReconciliationIssue = {
    type: "STALE_ENGINE",
    severity: "ticket",
    accountId: input.accountId,
    reasonCode: "ENGINE_TEST_FIRE",
    message: "Test-fire alert from engine operations drill",
    measured: { test: true },
  };
  await publishEngineAlert({ issue, correlationId: input.correlationId, now });
  await recordEngineMetric({
    name: "alert.testfire.count",
    value: 1,
    scope: "ACCOUNT",
    scopeId: input.accountId,
    tags: { severity: issue.severity, reasonCode: issue.reasonCode },
    measuredAt: now,
  });

  return {
    alertsPublished: 1,
    telemetry: buildEngineTelemetryEvent({
      event: "engine.alert.testfire.completed",
      level: "info",
      correlationId: input.correlationId,
      accountId: input.accountId,
      reasonCode: issue.reasonCode,
      payload: { alertsPublished: 1 },
      occurredAt: now,
    }),
  };
}
