import { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { vi } from "vitest";

// Deliberately small Prisma boundary double, not a database emulator. It supports
// only queries used by this fixture and fails closed on unknown SQL/operators.
// Serial callback transactions model rollback, NOT row locks or concurrency.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const moneyFields = new Set([
  "cashBalance", "initialBalance", "reservedCash", "reservedQty", "qty", "filledQty",
  "quantity", "riskAmount", "cashAmount", "approvedQty", "buyingPowerRequired",
  "realizedPnl", "openRiskAmount", "grossExposureAmount", "averageCost", "totalCost",
  "price", "commission", "plannedRiskAmount", "filledAvgPrice", "limitPrice", "stopPrice",
]);
function copy<T>(value: T): T {
  if (value instanceof Decimal) return new Decimal(value) as T;
  if (value instanceof Date) return new Date(value) as T;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])) as T;
  return value;
}

export function createV2SandboxStore() {
  const tables: Record<string, Row[]> = {};
  const prisma: Row = {};
  let sequence = 0;
  let failedAuditPrefix: string | null = null;
  const rejectedTriggerHasKey = Prisma.dmmf.datamodel.models
    .find((model) => model.name === "RejectedTrigger")?.fields
    .some((field) => field.name === "idempotencyKey" && field.isUnique) ?? false;
  const names = [
    "account", "position", "order", "fill", "transaction", "equitySnapshot",
    "tradingProfile", "tradingProfileVersion", "strategyVersion", "riskPolicyVersion",
    "setupSignalRecord", "scoreCardRecord", "qualityDecisionRecord", "riskDecisionRecord",
    "riskReservation", "dailyRiskState", "marketSession", "engineKillSwitch",
    "tradePlanRecord", "tradeEpisode", "tradeOrderLeg", "fillAttribution",
    "engineJournalEntry", "rejectedTrigger",
  ];
  function relation(model: string, row: Row, key: string): Row | Row[] | null | undefined {
    const one = (table: string, field: string, value: unknown) => tables[table].find((r) => r[field] === value) ?? null;
    if (key === "account") return one("account", "id", row.accountId);
    if (model === "tradingProfile" && key === "activeVersion") return one("tradingProfileVersion", "id", row.activeVersionId);
    if (key === "riskDecision") return one("riskDecisionRecord", "id", row.riskDecisionId);
    if (key === "reservation") return one("riskReservation", "riskDecisionId", row.id);
    if (key === "plan") return one("tradePlanRecord", "id", row.planId);
    if (key === "trade") return one("tradeEpisode", "id", row.tradeId);
    if (key === "order") return one("order", "id", row.orderId);
    if (key === "orderLeg") return one("tradeOrderLeg", "id", row.orderLegId);
    if (key === "orderLegs") return tables.tradeOrderLeg.filter((r) => r.tradeId === row.id);
    if (key === "tradeOrderLegs") return tables.tradeOrderLeg.filter((r) => r.orderId === row.id);
    if (key === "attribution") return one("fillAttribution", "fillId", row.id);
    return undefined;
  }
  function matches(model: string, row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, wanted]) => {
      if (key === "OR") return wanted.some((w: Row) => matches(model, row, w));
      if (key === "AND") return (Array.isArray(wanted) ? wanted : [wanted]).every((w: Row) => matches(model, row, w));
      const related = relation(model, row, key);
      const actual = related === undefined ? row[key] : related;
      if (wanted === null) return actual == null;
      if (wanted instanceof Date) return actual instanceof Date && actual.getTime() === wanted.getTime();
      if (wanted && typeof wanted === "object" && !(wanted instanceof Decimal)) {
        if ("in" in wanted) return wanted.in.includes(actual);
        if ("lte" in wanted) return actual <= wanted.lte;
        if ("not" in wanted) return actual !== wanted.not;
        if ("some" in wanted) return Array.isArray(actual) && actual.some((r) => matches("tradeOrderLeg", r, wanted.some));
        if (actual && typeof actual === "object") return matches(key, actual, wanted);
        // Prisma compound unique selectors flatten into fields on the row.
        if (key.includes("_") && actual === undefined) return matches(model, row, wanted);
        throw new Error(`Unsupported fixture filter ${model}.${key}`);
      }
      return actual === wanted;
    });
  }
  const relationModels: Record<string, string> = {
    account: "account", activeVersion: "tradingProfileVersion", riskDecision: "riskDecisionRecord",
    reservation: "riskReservation", plan: "tradePlanRecord", trade: "tradeEpisode", order: "order",
    orderLeg: "tradeOrderLeg", orderLegs: "tradeOrderLeg", tradeOrderLegs: "tradeOrderLeg", attribution: "fillAttribution",
  };
  function hydrate(model: string, row: Row | null, args: Row = {}): Row | null {
    if (!row) return null;
    const result = copy(row);
    for (const [key, options] of Object.entries(args.include ?? {})) {
      const related = relation(model, row, key);
      if (related === undefined) throw new Error(`Unsupported fixture include ${model}.${key}`);
      const nested = options === true ? {} : options as Row;
      result[key] = Array.isArray(related)
        ? related.map((r) => hydrate(relationModels[key], r, nested))
        : hydrate(relationModels[key], related, nested);
    }
    return result;
  }
  function apply(row: Row, data: Row) {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (value && typeof value === "object" && ("increment" in value || "decrement" in value)) {
        const delta = value.increment ?? -Number(value.decrement);
        row[key] = moneyFields.has(key) ? new Decimal(row[key] ?? "0").add(delta) : (row[key] ?? 0) + Number(delta);
      } else row[key] = moneyFields.has(key) && value !== null ? new Decimal(String(value)) : copy(value);
    }
    row.updatedAt = new Date();
  }
  function insert(model: string, data: Row) {
    if (["riskReservation", "tradePlanRecord", "engineJournalEntry"].includes(model) && !data.idempotencyKey) {
      throw new Error(`Fixture persistence requires ${model}.idempotencyKey in create data`);
    }
    const row: Row = { id: `${model}-${++sequence}`, createdAt: new Date(), updatedAt: new Date() };
    if (model === "order") Object.assign(row, { filledQty: new Decimal("0"), reservedQty: new Decimal("0"), reservedCash: new Decimal("0"), submittedAt: new Date(), notional: null });
    if (model === "tradeEpisode") Object.assign(row, { openedAt: null, closedAt: null, realizedPnl: new Decimal("0") });
    if (model === "dailyRiskState") Object.assign(row, { realizedPnl: new Decimal("0"), consecutiveLosses: 0, currentDrawdownPct: 0, openRiskAmount: new Decimal("0"), grossExposureAmount: new Decimal("0"), entriesApproved: 0 });
    if (model === "position") Object.assign(row, { reservedQty: new Decimal("0"), realizedPnl: new Decimal("0"), currentPrice: null, marketValue: null });
    apply(row, data);
    tables[model].push(row);
    return row;
  }
  for (const model of names) {
    tables[model] = [];
    const find = (args: Row = {}) => tables[model].filter((r) => matches(model, r, args.where));
    prisma[model] = {
      findUnique: vi.fn(async (args: Row) => hydrate(model, find(args)[0] ?? null, args)),
      findUniqueOrThrow: vi.fn(async (args: Row) => {
        const row = find(args)[0];
        if (!row) throw new Error(`Missing fixture ${model}`);
        return hydrate(model, row, args);
      }),
      findFirst: vi.fn(async (args: Row) => hydrate(model, find(args)[0] ?? null, args)),
      findMany: vi.fn(async (args: Row = {}) => find(args).map((r) => hydrate(model, r, args))),
      count: vi.fn(async (args: Row = {}) => find(args).length),
      create: vi.fn(async (args: Row) => hydrate(model, insert(model, args.data), args)),
      upsert: vi.fn(async (args: Row) => {
        // Consult generated schema metadata, without constructing a DB client.
        // Do not silently invent the currently absent unique audit key.
        if (model === "rejectedTrigger" && "idempotencyKey" in args.where && !rejectedTriggerHasKey) {
          throw new Error("RejectedTrigger schema has no idempotencyKey unique selector");
        }
        if (model === "engineJournalEntry" && failedAuditPrefix && args.where.idempotencyKey.startsWith(failedAuditPrefix)) throw new Error("fixture audit unavailable");
        let row = find(args)[0];
        if (row) apply(row, args.update); else row = insert(model, args.create);
        return hydrate(model, row, args);
      }),
      update: vi.fn(async (args: Row) => {
        const row = find(args)[0];
        if (!row) throw new Error(`Missing fixture update ${model}`);
        apply(row, args.data);
        return hydrate(model, row, args);
      }),
      updateMany: vi.fn(async (args: Row) => {
        const rows = find(args);
        rows.forEach((r) => apply(r, args.data));
        return { count: rows.length };
      }),
      delete: vi.fn(async (args: Row) => {
        const row = find(args)[0];
        if (!row) throw new Error(`Missing fixture delete ${model}`);
        tables[model].splice(tables[model].indexOf(row), 1);
        return copy(row);
      }),
      aggregate: vi.fn(async (args: Row) => ({ _sum: Object.fromEntries(Object.keys(args._sum).map((key) => [key, find(args).reduce((sum, r) => sum.add(r[key] ?? "0"), new Decimal("0"))])) })),
    };
  }
  prisma.$transaction = vi.fn(async (callback: (tx: Row) => Promise<unknown>) => {
    const snapshot = copy(tables);
    try { return await callback(prisma); }
    catch (error) { for (const name of names) tables[name] = snapshot[name]; throw error; }
  });
  prisma.$queryRawUnsafe = vi.fn(async (sql: string) => {
    if (!/^SELECT "id" FROM "(Account|trade_plan_records|trade_episodes)" WHERE "id" = \$1 FOR UPDATE$/.test(sql)) throw new Error(`Unsupported fixture SQL: ${sql}`);
    return []; // Lock request recorded; no claim that a lock is actually held.
  });
  prisma.$executeRaw = vi.fn(async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const sql = parts.join("?");
    if (sql.includes('SET "cashBalance" = "cashBalance" +')) {
      const account = tables.account.find((r) => r.id === values[1]);
      if (!account) return 0;
      const balance = account.cashBalance.add(String(values[0]));
      if (balance.lt(account.reservedCash)) return 0;
      account.cashBalance = balance;
      return 1;
    }
    if (sql.includes('SET "reservedCash" = GREATEST')) {
      const account = tables.account.find((r) => r.id === values[1]);
      if (!account) return 0;
      account.reservedCash = Decimal.max("0", account.reservedCash.sub(String(values[0])));
      return 1;
    }
    if (sql.includes('SET "reservedQty" = GREATEST')) {
      const position = tables.position.find((r) => r.accountId === values[1] && r.symbol === values[2]);
      if (!position) return 0;
      position.reservedQty = Decimal.max("0", position.reservedQty.sub(String(values[0])));
      return 1;
    }
    throw new Error(`Unsupported fixture SQL: ${sql}`);
  });
  return {
    prisma, tables,
    seed: insert,
    failAudit(prefix: string | null) { failedAuditPrefix = prefix; },
    reset() { for (const name of names) tables[name] = []; sequence = 0; failedAuditPrefix = null; },
  };
}
