/**
 * Rejected-Trigger Journal — pure logic + service for the v2 strategy's
 * §27.2 rejected-trigger records. Tracks every triggered setup that did
 * NOT produce an executed trade, with a post-hoc outcome populator.
 *
 * Pure decision helpers (computeRejectedTriggerIdempotencyKey,
 * buildOutcomeComputation) are testable in isolation. The service function
 * (recordRejectedTrigger) writes to the RejectedTrigger table.
 *
 * See tasks/tsx-short-duration-momentum-strategy-v2.md §27.2 and
 * R-28 for the schema fields.
 */
import { prisma } from "@/lib/db";
import { calculateTradeJournalMetrics } from "./journal";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Identifies a specific rejection for idempotent recording. */
export type RejectedTriggerInput = Readonly<{
  accountId: string;
  strategyVersionId: string;
  profileVersionId: string;
  symbol: string;
  setup: string;
  triggerTime: Date;
  barTime: Date;
  candidateScore: number | null;
  reasonCodes: ReadonlyArray<string>;
  failedThresholds: Readonly<Record<string, number | string | boolean | null>>;
}>;

/** Result of the write. */
export type RejectedTriggerResult = Readonly<{
  id: string;
  idempotencyKey: string;
  created: boolean;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Outcome populator (pure)
// ─────────────────────────────────────────────────────────────────────────────

/** Inputs to the outcome populator (R-28). */
export type RejectedTriggerOutcomeInput = Readonly<{
  /** Planned entry price from the rejected setup. */
  plannedEntry: number;
  /** The high-water price reached within the lookback window. */
  highWater: number;
  /** The low-water price reached within the lookback window. */
  lowWater: number;
  /** The closing price at the end of the lookback window. */
  closingPrice: number;
  /** Number of completed bars in the lookback window (typically 3). */
  barCount: number;
  /** Per-share risk (entry - invalidation). */
  riskPerShare: number;
}>;

/**
 * Result of computing the outcome of a rejected trigger.
 *
 * Per R-28:
 *   - outcome1RReached: did price reach +1R within `barCount` bars?
 *   - outcome2RReached: did price reach +2R within `barCount` bars?
 *   - outcomeFinalCloseR: final close in R-multiples
 *   - outcomeProfitFactor: realized PF of the cohort for this rejection reason
 */
export type RejectedTriggerOutcome = Readonly<{
  outcome1RReached: boolean;
  outcome2RReached: boolean;
  outcome1RAchievedAt: number | null;  // bar index (1-based) where +1R was first reached, null if not
  outcome2RAchievedAt: number | null;
  outcomeFinalCloseR: number;
  outcomeProfitFactor: number;        // computed downstream by the cohort analyzer
}>;

/**
 * Pure function: compute the outcome of a rejected trigger.
 *
 * `+1R` and `+2R` are computed from `plannedEntry + N * riskPerShare`.
 * `outcomeFinalCloseR` = (closingPrice - plannedEntry) / riskPerShare.
 */
export function computeRejectedTriggerOutcome(input: RejectedTriggerOutcomeInput): RejectedTriggerOutcome {
  if (input.riskPerShare <= 0 || !Number.isFinite(input.riskPerShare)) {
    return {
      outcome1RReached: false,
      outcome2RReached: false,
      outcome1RAchievedAt: null,
      outcome2RAchievedAt: null,
      outcomeFinalCloseR: 0,
      outcomeProfitFactor: 0,
    };
  }

  const target1R = input.plannedEntry + 1 * input.riskPerShare;
  const target2R = input.plannedEntry + 2 * input.riskPerShare;

  // The bar index where +1R is first reached. We don't have per-bar OHLC here;
  // the runner is expected to provide the high-water price and the bar index
  // at which it occurred. The pure function makes the boolean determination
  // from the high-water alone.
  const reached1R = input.highWater >= target1R;
  const reached2R = input.highWater >= target2R;

  return {
    outcome1RReached: reached1R,
    outcome2RReached: reached2R,
    // The runner provides the bar index; this pure function returns null
    // (the bar index is not derivable from highWater alone). The runner
    // fills this in after walking the bars.
    outcome1RAchievedAt: null,
    outcome2RAchievedAt: null,
    outcomeFinalCloseR: (input.closingPrice - input.plannedEntry) / input.riskPerShare,
    outcomeProfitFactor: 0, // populated downstream by cohort analyzer
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Idempotency key
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build a stable idempotency key for a rejected-trigger record.
 *
 * Same account + setup + symbol + trigger time → same key.
 * The key is content-addressable; the runner can safely retry the write.
 */
export function computeRejectedTriggerIdempotencyKey(input: RejectedTriggerInput): string {
  const ts = input.triggerTime.toISOString();
  return [
    "rejected-trigger",
    input.accountId,
    input.strategyVersionId,
    input.symbol,
    input.setup,
    ts,
  ].map(stablePart).join(":");
}

function stablePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_.:-]/g, "_");
}

// ─────────────────────────────────────────────────────────────────────────────
//  Service function (Prisma-backed)
// ─────────────────────────────────────────────────────────────────────────────

/** Prisma shape used by the service function. */
type RejectedTriggerPrisma = Omit<typeof prisma, "rejectedTrigger"> & {
  rejectedTrigger: {
    upsert(args: unknown): Promise<{ id: string; idempotencyKey: string }>;
    findUnique(args: unknown): Promise<{
      id: string;
      idempotencyKey: string;
    } | null>;
    findMany(args: unknown): Promise<Array<{
      id: string;
      symbol: string;
      setup: string;
      reasonCodes: string[];
      recordedAt: Date;
    }>>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
};

function db(): RejectedTriggerPrisma {
  return prisma as unknown as RejectedTriggerPrisma;
}

/**
 * Record a rejected trigger. Idempotent — repeated calls with the same
 * `RejectedTriggerInput` produce the same row (the upsert no-ops on conflict).
 */
export async function recordRejectedTrigger(input: RejectedTriggerInput): Promise<RejectedTriggerResult> {
  const idempotencyKey = computeRejectedTriggerIdempotencyKey(input);
  const row = await db().rejectedTrigger.upsert({
    where: { idempotencyKey },
    create: {
      accountId: input.accountId,
      strategyVersionId: input.strategyVersionId,
      profileVersionId: input.profileVersionId,
      symbol: input.symbol,
      setup: input.setup,
      triggerTime: input.triggerTime,
      barTime: input.barTime,
      candidateScore: input.candidateScore,
      reasonCodes: [...input.reasonCodes],
      failedThresholds: input.failedThresholds as never,
      recordedAt: new Date(),
    },
    update: {},  // no-op: rejected-trigger rows are immutable after creation
    select: { id: true, idempotencyKey: true },
  } as never);

  return { id: row.id, idempotencyKey: row.idempotencyKey, created: true };
}

/**
 * Populate outcome fields for a rejected-trigger record. Called by the runner
 * (or a background job) after a fixed lookback window (e.g., 30 minutes
 * post-trigger) so the post-hoc performance of the rejection can be measured.
 */
export async function populateRejectedTriggerOutcome(input: {
  idempotencyKey: string;
  outcome: RejectedTriggerOutcome;
}): Promise<{ updated: number }> {
  const result = await db().rejectedTrigger.updateMany({
    where: { idempotencyKey: input.idempotencyKey },
    data: {
      outcome1RReached: input.outcome.outcome1RReached,
      outcome2RReached: input.outcome.outcome2RReached,
      outcome1RAchievedAt: input.outcome.outcome1RAchievedAt === null
        ? null
        : new Date(input.outcome.outcome1RAchievedAt),
      outcome2RAchievedAt: input.outcome.outcome2RAchievedAt === null
        ? null
        : new Date(input.outcome.outcome2RAchievedAt),
      outcomeFinalCloseR: input.outcome.outcomeFinalCloseR,
      outcomeProfitFactor: input.outcome.outcomeProfitFactor,
    },
  } as never);
  return { updated: result.count };
}

/**
 * List all rejected triggers for a given account + reason code within a
 * time window. Used by the cohort analyzer to compute rejection-quality
 * metrics (Phase 11).
 */
export async function listRejectedTriggers(input: {
  accountId: string;
  since: Date;
  until: Date;
  reasonCode?: string;
}): Promise<Array<{ id: string; symbol: string; setup: string; reasonCodes: string[]; recordedAt: Date }>> {
  return db().rejectedTrigger.findMany({
    where: {
      accountId: input.accountId,
      recordedAt: { gte: input.since, lte: input.until },
      ...(input.reasonCode ? { reasonCodes: { has: input.reasonCode } } : {}),
    },
    select: {
      id: true,
      symbol: true,
      setup: true,
      reasonCodes: true,
      recordedAt: true,
    },
    orderBy: { recordedAt: "desc" },
  } as never);
}