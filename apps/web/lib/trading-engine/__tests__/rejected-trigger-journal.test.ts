import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    rejectedTrigger: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import {
  computeRejectedTriggerIdempotencyKey,
  computeRejectedTriggerOutcome,
  listRejectedTriggers,
  populateRejectedTriggerOutcome,
  recordRejectedTrigger,
  type RejectedTriggerInput,
} from "@/lib/trading-engine/rejected-trigger-journal";

const prismaMock = vi.mocked(prisma);
const upsertMock = prismaMock.rejectedTrigger.upsert as ReturnType<typeof vi.fn>;
const updateManyMock = prismaMock.rejectedTrigger.updateMany as ReturnType<typeof vi.fn>;
const findManyMock = prismaMock.rejectedTrigger.findMany as ReturnType<typeof vi.fn>;

// ─────────────────────────────────────────────────────────────────────────────
//  Fixtures
// ─────────────────────────────────────────────────────────────────────────────

function baseInput(overrides: Partial<RejectedTriggerInput> = {}): RejectedTriggerInput {
  return {
    accountId: "acct-1",
    strategyVersionId: "TSX_SHORT_DURATION_MOMENTUM.v2",
    profileVersionId: "DEFAULT_TSX_INTRADAY.v2",
    symbol: "BTE.TO",
    setup: "BREAKOUT_RETEST",
    triggerTime: new Date("2026-09-21T15:25:00.000Z"),
    barTime: new Date("2026-09-21T15:25:00.000Z"),
    candidateScore: 78,
    reasonCodes: ["NEUTRAL_SCORE_BELOW_THRESHOLD", "GAP_ELEVATED_SCORE_BELOW_REQUIRED"],
    failedThresholds: { requiredMinScore: 80, actualScore: 78, gapBand: "ELEVATED" },
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Pure: computeRejectedTriggerIdempotencyKey
// ─────────────────────────────────────────────────────────────────────────────

describe("rejected-trigger-journal: computeRejectedTriggerIdempotencyKey", () => {
  it("produces a stable, content-addressable key", () => {
    const a = computeRejectedTriggerIdempotencyKey(baseInput());
    const b = computeRejectedTriggerIdempotencyKey(baseInput());
    expect(a).toBe(b);
  });

  it("differs when accountId differs", () => {
    const a = computeRejectedTriggerIdempotencyKey(baseInput({ accountId: "acct-1" }));
    const b = computeRejectedTriggerIdempotencyKey(baseInput({ accountId: "acct-2" }));
    expect(a).not.toBe(b);
  });

  it("differs when symbol differs", () => {
    const a = computeRejectedTriggerIdempotencyKey(baseInput({ symbol: "BTE.TO" }));
    const b = computeRejectedTriggerIdempotencyKey(baseInput({ symbol: "XOM.TO" }));
    expect(a).not.toBe(b);
  });

  it("differs when setup differs", () => {
    const a = computeRejectedTriggerIdempotencyKey(baseInput({ setup: "BREAKOUT_RETEST" }));
    const b = computeRejectedTriggerIdempotencyKey(baseInput({ setup: "VWAP_RECLAIM" }));
    expect(a).not.toBe(b);
  });

  it("differs when trigger time differs", () => {
    const t1 = new Date("2026-09-21T15:25:00.000Z");
    const t2 = new Date("2026-09-21T15:30:00.000Z");
    const a = computeRejectedTriggerIdempotencyKey(baseInput({ triggerTime: t1 }));
    const b = computeRejectedTriggerIdempotencyKey(baseInput({ triggerTime: t2 }));
    expect(a).not.toBe(b);
  });

  it("starts with 'rejected-trigger:' prefix for log grep-ability", () => {
    const key = computeRejectedTriggerIdempotencyKey(baseInput());
    expect(key.startsWith("rejected-trigger:")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Pure: computeRejectedTriggerOutcome (R-28)
// ─────────────────────────────────────────────────────────────────────────────

describe("rejected-trigger-journal: computeRejectedTriggerOutcome (R-28)", () => {
  it("returns 1R reached when highWater >= entry + 1*R", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.65,  // +0.18 = +1.5R
      lowWater: 8.40,
      closingPrice: 8.55,
      barCount: 3,
      riskPerShare: 0.12,
    });
    expect(outcome.outcome1RReached).toBe(true);
    expect(outcome.outcome2RReached).toBe(true);
    expect(outcome.outcomeFinalCloseR).toBeCloseTo(0.667, 3);  // (8.55-8.47)/0.12
  });

  it("returns 1R reached but 2R not reached", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.55,  // +0.08 = +0.67R → 1R yes, 2R no
      lowWater: 8.40,
      closingPrice: 8.50,
      barCount: 3,
      riskPerShare: 0.12,
    });
    expect(outcome.outcome1RReached).toBe(true);
    expect(outcome.outcome2RReached).toBe(false);
  });

  it("returns neither reached when highWater < entry + 1*R", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.50,  // +0.03 = +0.25R → below 1R
      lowWater: 8.30,
      closingPrice: 8.45,
      barCount: 3,
      riskPerShare: 0.12,
    });
    expect(outcome.outcome1RReached).toBe(false);
    expect(outcome.outcome2RReached).toBe(false);
    expect(outcome.outcomeFinalCloseR).toBeCloseTo(-0.167, 3);  // (8.45-8.47)/0.12
  });

  it("highWater exactly at +1R (boundary) → 1R reached", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.59,  // exactly 8.47 + 0.12 = +1R
      lowWater: 8.40,
      closingPrice: 8.50,
      barCount: 3,
      riskPerShare: 0.12,
    });
    expect(outcome.outcome1RReached).toBe(true);
  });

  it("highWater exactly at +2R (boundary) → 2R reached", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.71,  // exactly 8.47 + 0.24 = +2R
      lowWater: 8.40,
      closingPrice: 8.60,
      barCount: 3,
      riskPerShare: 0.12,
    });
    expect(outcome.outcome2RReached).toBe(true);
  });

  it("zero risk per share: defensively returns all-false", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.65,
      lowWater: 8.40,
      closingPrice: 8.50,
      barCount: 3,
      riskPerShare: 0,
    });
    expect(outcome.outcome1RReached).toBe(false);
    expect(outcome.outcome2RReached).toBe(false);
    expect(outcome.outcomeFinalCloseR).toBe(0);
  });

  it("non-finite risk per share: defensively returns all-false", () => {
    const outcome = computeRejectedTriggerOutcome({
      plannedEntry: 8.47,
      highWater: 8.65,
      lowWater: 8.40,
      closingPrice: 8.50,
      barCount: 3,
      riskPerShare: NaN,
    });
    expect(outcome.outcome1RReached).toBe(false);
    expect(outcome.outcome2RReached).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Service: recordRejectedTrigger
// ─────────────────────────────────────────────────────────────────────────────

const rejectedTriggerModel = Prisma.dmmf.datamodel.models.find((model) => model.name === "RejectedTrigger")!;

function expectedId(key: string): string {
  return `rejected-trigger:${createHash("sha256").update(key).digest("hex")}`;
}

function expectSchemaFields(fields: Record<string, unknown>): void {
  const names = rejectedTriggerModel.fields.map((field) => field.name);
  for (const name of Object.keys(fields)) expect(names).toContain(name);
}

describe("rejected-trigger-journal: recordRejectedTrigger (service)", () => {
  let rows: Map<string, Prisma.RejectedTriggerUncheckedCreateInput>;

  beforeEach(() => {
    vi.clearAllMocks();
    rows = new Map();
    upsertMock.mockImplementation(async (args: Prisma.RejectedTriggerUpsertArgs) => {
      const uniqueFields = rejectedTriggerModel.fields.filter((field) => field.isId || field.isUnique);
      expect(Object.keys(args.where)).toEqual(["id"]);
      expect(uniqueFields.map((field) => field.name)).toContain("id");
      expectSchemaFields(args.where);
      expectSchemaFields(args.create);
      expectSchemaFields(args.update);
      expectSchemaFields(args.select ?? {});
      expect(args.create.id).toBe(args.where.id);
      expect(args.select).toEqual({ id: true });
      const id = args.where.id!;
      if (!rows.has(id)) rows.set(id, args.create);
      return { id: rows.get(id)!.id };
    });
  });

  it("uses the actual primary-key contract in both DMMF and checked-in schema", () => {
    expect(rejectedTriggerModel).toBeDefined();
    expect(rejectedTriggerModel.fields.filter((field) => field.isId || field.isUnique).map((field) => field.name)).toEqual(["id"]);
    expect(rejectedTriggerModel.uniqueFields).toEqual([]);
    expect(rejectedTriggerModel.uniqueIndexes).toEqual([]);
    expect(rejectedTriggerModel.fields.some((field) => field.name === "idempotencyKey")).toBe(false);

    const schema = readFileSync(new URL("../../../prisma/schema.prisma", import.meta.url), "utf8");
    const model = schema.match(/model RejectedTrigger \{([\s\S]*?)\n\}/)?.[1];
    expect(model).toMatch(/\bid\s+String\s+@id\b/);
    expect(model).not.toMatch(/idempotencyKey|@@unique|@@id|@unique/);
  });

  it("writes a deterministic id and returns the logical key without selecting an invented field", async () => {
    const input = baseInput();
    const key = computeRejectedTriggerIdempotencyKey(input);
    const result = await recordRejectedTrigger(input);
    expect(result).toEqual({ id: expectedId(key), idempotencyKey: key, created: true });
    expect(upsertMock).toHaveBeenCalledTimes(1);
    expect(upsertMock.mock.calls[0][0].where).toEqual({ id: result.id });
  });

  it("preserves all input fields in the create payload", async () => {
    const input = baseInput();
    await recordRejectedTrigger(input);
    expect(upsertMock.mock.calls[0][0].create).toEqual({
      ...input,
      id: expectedId(computeRejectedTriggerIdempotencyKey(input)),
      recordedAt: expect.any(Date),
    });
  });

  it("retries reuse the same row and do not overwrite the original rejection", async () => {
    const first = await recordRejectedTrigger(baseInput());
    const second = await recordRejectedTrigger(baseInput({
      profileVersionId: "other-profile",
      barTime: new Date("2026-09-21T15:30:00.000Z"),
      candidateScore: 10,
      reasonCodes: ["OTHER_REASON"],
      failedThresholds: { requiredMinScore: 90 },
    }));
    expect(second).toEqual(first);
    expect(rows.size).toBe(1);
    expect(rows.get(first.id)).toMatchObject({ candidateScore: 78, profileVersionId: baseInput().profileVersionId });
    expect(upsertMock).toHaveBeenCalledTimes(2);
    for (const [call] of upsertMock.mock.calls) {
      expect(call.where).toEqual({ id: first.id });
      expect(call.update).toEqual({});
    }
  });

  it.each([
    { accountId: "acct-2" },
    { strategyVersionId: "TSX_SHORT_DURATION_MOMENTUM.v3" },
    { symbol: "XOM.TO" },
    { setup: "VWAP_RECLAIM" },
    { triggerTime: new Date("2026-09-21T15:30:00.000Z") },
  ])("isolates logical trigger identity for %j", async (overrides) => {
    const first = await recordRejectedTrigger(baseInput());
    const second = await recordRejectedTrigger(baseInput(overrides));
    expect(second.id).not.toBe(first.id);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(rows.size).toBe(2);
  });

  it("populates outcomes using the same primary key as recording", async () => {
    const recorded = await recordRejectedTrigger(baseInput());
    updateManyMock.mockResolvedValue({ count: 1 });
    await populateRejectedTriggerOutcome({
      idempotencyKey: recorded.idempotencyKey,
      outcome: computeRejectedTriggerOutcome({
        plannedEntry: 8.47, highWater: 8.65, lowWater: 8.40,
        closingPrice: 8.55, barCount: 3, riskPerShare: 0.12,
      }),
    });
    const call = updateManyMock.mock.calls[0][0];
    expectSchemaFields(call.where);
    expectSchemaFields(call.data);
    expect(call.where).toEqual({ id: recorded.id });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Service: populateRejectedTriggerOutcome
// ─────────────────────────────────────────────────────────────────────────────

describe("rejected-trigger-journal: populateRejectedTriggerOutcome (service)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("updates the outcome fields", async () => {
    updateManyMock.mockResolvedValue({ count: 1 });
    const result = await populateRejectedTriggerOutcome({
      idempotencyKey: "rejected-trigger:...",
      outcome: {
        outcome1RReached: true,
        outcome2RReached: false,
        outcome1RAchievedAt: null,
        outcome2RAchievedAt: null,
        outcomeFinalCloseR: 0.5,
        outcomeProfitFactor: 0,
      },
    });
    expect(result.updated).toBe(1);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
  });

  it("converts bar indices to dates when populated", async () => {
    updateManyMock.mockResolvedValue({ count: 1 });
    await populateRejectedTriggerOutcome({
      idempotencyKey: "key",
      outcome: {
        outcome1RReached: true,
        outcome2RReached: true,
        outcome1RAchievedAt: 1716148800000,  // ms epoch
        outcome2RAchievedAt: 1716149100000,
        outcomeFinalCloseR: 1.5,
        outcomeProfitFactor: 1.2,
      },
    });
    const call = updateManyMock.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data.outcome1RAchievedAt).toBeInstanceOf(Date);
    expect(call.data.outcome2RAchievedAt).toBeInstanceOf(Date);
  });

  it("keeps bar indices as null when not reached", async () => {
    updateManyMock.mockResolvedValue({ count: 1 });
    await populateRejectedTriggerOutcome({
      idempotencyKey: "key",
      outcome: {
        outcome1RReached: false,
        outcome2RReached: false,
        outcome1RAchievedAt: null,
        outcome2RAchievedAt: null,
        outcomeFinalCloseR: -0.5,
        outcomeProfitFactor: 0,
      },
    });
    const call = updateManyMock.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data.outcome1RAchievedAt).toBeNull();
    expect(call.data.outcome2RAchievedAt).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Service: listRejectedTriggers (cohort analyzer input)
// ─────────────────────────────────────────────────────────────────────────────

describe("rejected-trigger-journal: listRejectedTriggers (cohort input)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("queries by account + time range", async () => {
    findManyMock.mockResolvedValue([]);
    await listRejectedTriggers({
      accountId: "acct-1",
      since: new Date("2026-09-21T13:30:00.000Z"),
      until: new Date("2026-09-21T20:00:00.000Z"),
    });
    const call = findManyMock.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(call.where.accountId).toBe("acct-1");
    expect((call.where.recordedAt as { gte: Date; lte: Date }).gte).toBeInstanceOf(Date);
  });

  it("includes reasonCode filter when supplied", async () => {
    findManyMock.mockResolvedValue([]);
    await listRejectedTriggers({
      accountId: "acct-1",
      since: new Date(),
      until: new Date(),
      reasonCode: "NEUTRAL_SCORE_BELOW_THRESHOLD",
    });
    const call = findManyMock.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(call.where.reasonCodes).toEqual({ has: "NEUTRAL_SCORE_BELOW_THRESHOLD" });
  });

  it("omits reasonCode filter when not supplied", async () => {
    findManyMock.mockResolvedValue([]);
    await listRejectedTriggers({
      accountId: "acct-1",
      since: new Date(),
      until: new Date(),
    });
    const call = findManyMock.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(call.where.reasonCodes).toBeUndefined();
  });
});