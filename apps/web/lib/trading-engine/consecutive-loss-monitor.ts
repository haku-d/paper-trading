/**
 * Consecutive-Loss Monitor — sibling to `daily-loss-monitor.ts`.
 *
 * Per v2 §3.3 + R-17: when an account has N consecutive closed losing
 * trades in the same session, a session-scoped kill switch is activated.
 * Once active, no new entries are allowed for the rest of the session
 * (regardless of whether the daily-loss limit is reached).
 *
 * The monitor is a sibling to `monitorAccountDailyLoss`:
 *   - Daily-loss check runs **at every position close** (existing).
 *   - Consecutive-loss check runs **at every position close**, parallel.
 *   - Both monitors write to `EngineKillSwitch` independently.
 *   - The runner consults `EngineKillSwitch` to decide whether to allow
 *     new entries; both kill-switch records are honored.
 *
 * This monitor does NOT increment `consecutiveLosses`. The trade-close
 * path is responsible for updating `DailyRiskState.consecutiveLosses`
 * based on the trade's realized P&L. The monitor only checks the current
 * value and activates the kill switch when the threshold is reached.
 */
import { prisma } from "@/lib/db";
import { getXtseSession } from "./xtse-calendar";

export const ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED = "ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED";

/** Default threshold from v2 §3.3. */
export const DEFAULT_CONSECUTIVE_LOSS_THRESHOLD = 3;

export type ConsecutiveLossMonitorResult =
  | {
      outcome: "OK";
      accountId: string;
      sessionId: string;
      consecutiveLosses: number;
      threshold: number;
    }
  | {
      outcome: "HALTED";
      accountId: string;
      sessionId: string;
      killSwitchId: string;
      created: boolean;
      consecutiveLosses: number;
      threshold: number;
    }
  | {
      outcome: "SKIPPED";
      accountId: string;
      sessionId: string;
      reason: "SESSION_NOT_FOUND" | "RISK_STATE_MISSING";
    };

// ─────────────────────────────────────────────────────────────────────────────
//  Prisma shape (matches daily-loss-monitor.ts pattern)
// ─────────────────────────────────────────────────────────────────────────────

type ConsecutiveLossMonitorPrisma = Omit<typeof prisma, "dailyRiskState" | "engineKillSwitch" | "marketSession"> & {
  dailyRiskState: {
    findUnique(args: unknown): Promise<{
      id: string;
      accountId: string;
      sessionId: string;
      consecutiveLosses: number;
    } | null>;
    create(args: unknown): Promise<{ id: string }>;
    update(args: unknown): Promise<{ id: string }>;
  };
  engineKillSwitch: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
    create(args: unknown): Promise<{ id: string }>;
  };
  marketSession: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
  };
};

function db(): ConsecutiveLossMonitorPrisma {
  return prisma as unknown as ConsecutiveLossMonitorPrisma;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Pure decision helper
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure decision: should the kill switch be activated?
 *
 *   consecutiveLosses >= threshold  →  HALT
 *   consecutiveLosses <  threshold  →  OK
 */
export function shouldHaltForConsecutiveLosses(input: {
  consecutiveLosses: number;
  threshold: number;
}): boolean {
  return input.consecutiveLosses >= input.threshold;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Check the account's consecutive-loss count and activate a kill switch
 * if the threshold is reached.
 *
 * Behavior per v2 §3.3 + R-17:
 *   - Reads the current `DailyRiskState` for the session.
 *   - If `consecutiveLosses >= threshold`, creates (or reuses) a kill switch
 *     with reason `ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED`.
 *   - Otherwise returns `OK`.
 *   - This monitor is independent of the daily-loss monitor: either
 *     kill switch blocks new entries.
 *
 * The threshold is sourced from the v2 profile's `risk.consecutiveLossLockCount`
 * (default 3). Falls back to `DEFAULT_CONSECUTIVE_LOSS_THRESHOLD` if absent.
 */
export async function monitorAccountConsecutiveLosses(input: {
  accountId: string;
  threshold?: number;
  now?: Date;
}): Promise<ConsecutiveLossMonitorResult> {
  const now = input.now ?? new Date();
  const threshold = input.threshold ?? DEFAULT_CONSECUTIVE_LOSS_THRESHOLD;

  // Find the current session for this point in time.
  const session = getXtseSession(now);
  if (!session.openAt || !session.sessionDate) {
    return {
      outcome: "SKIPPED",
      accountId: input.accountId,
      sessionId: "",
      reason: "SESSION_NOT_FOUND",
    };
  }

  // Persisted calendar days use UTC midnight, not the Toronto open timestamp
  // or the UTC calendar day of `now`. Prisma requires a DateTime input.
  const sessionRow = await prisma.marketSession.findFirst({
    where: { venue: "XTSE", sessionDate: new Date(`${session.sessionDate}T00:00:00.000Z`) },
    select: { id: true },
  });
  if (!sessionRow) {
    return {
      outcome: "SKIPPED",
      accountId: input.accountId,
      sessionId: session.sessionDate,
      reason: "SESSION_NOT_FOUND",
    };
  }

  // Read the daily risk state for this (account, session) pair.
  const riskState = await db().dailyRiskState.findUnique({
    where: { accountId_sessionId: { accountId: input.accountId, sessionId: sessionRow.id } },
    select: { id: true, accountId: true, sessionId: true, consecutiveLosses: true },
  });
  if (!riskState) {
    return {
      outcome: "SKIPPED",
      accountId: input.accountId,
      sessionId: sessionRow.id,
      reason: "RISK_STATE_MISSING",
    };
  }

  // Check the threshold.
  if (!shouldHaltForConsecutiveLosses({ consecutiveLosses: riskState.consecutiveLosses, threshold })) {
    return {
      outcome: "OK",
      accountId: input.accountId,
      sessionId: sessionRow.id,
      consecutiveLosses: riskState.consecutiveLosses,
      threshold,
    };
  }

  // Activate (or reuse) the kill switch.
  const killSwitch = await activateConsecutiveLossKillSwitch({
    accountId: input.accountId,
    metadata: {
      consecutiveLosses: riskState.consecutiveLosses,
      threshold,
      checkedAt: now.toISOString(),
    },
    now,
  });

  return {
    outcome: "HALTED",
    accountId: input.accountId,
    sessionId: sessionRow.id,
    killSwitchId: killSwitch.id,
    created: killSwitch.created,
    consecutiveLosses: riskState.consecutiveLosses,
    threshold,
  };
}

// ────────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * Update the consecutive-loss count for an account/session. Called by the
 * trade-close path when a trade's realized P&L is finalized.
 *
 * Behavior:
 *   - If the trade's realized P&L is < 0: increment `consecutiveLosses` by 1.
 *   - If the trade's realized P&L is >= 0: reset `consecutiveLosses` to 0.
 *
 * The update uses `upsert` so the DailyRiskState row is created if it
 * doesn't yet exist for this session.
 */
export type UpdateConsecutiveLossesResult = Readonly<{
  consecutiveLosses: number;
  resetToZero: boolean;
}>;

export async function updateConsecutiveLosses(input: {
  accountId: string;
  sessionId: string;
  realizedPnl: number | string;
}): Promise<UpdateConsecutiveLossesResult> {
  const pnl = Number(input.realizedPnl);
  const isLoss = Number.isFinite(pnl) && pnl < 0;

  // Read current value first to compute the new value.
  const current = await db().dailyRiskState.findUnique({
    where: { accountId_sessionId: { accountId: input.accountId, sessionId: input.sessionId } },
    select: { id: true, consecutiveLosses: true },
  });

  // Defensive: if P&L is non-finite (system error, missing data), do not
  // touch the counter. Return the current value as-is. The runner is
  // expected to log the anomaly and skip the trade-close update.
  if (!Number.isFinite(pnl)) {
    return {
      consecutiveLosses: current?.consecutiveLosses ?? 0,
      resetToZero: false,
    };
  }

  const newValue = isLoss ? (current?.consecutiveLosses ?? 0) + 1 : 0;
  const resetToZero = !isLoss;

  // Upsert: create if missing, otherwise update.
  // We use Prisma's `update` if the row exists, otherwise `create`.
  if (current) {
    await db().dailyRiskState.update({
      where: { id: current.id },
      data: { consecutiveLosses: newValue },
    });
  } else {
    await db().dailyRiskState.create({
      data: {
        accountId: input.accountId,
        sessionId: input.sessionId,
        consecutiveLosses: newValue,
      },
    });
  }

  return { consecutiveLosses: newValue, resetToZero };
}

async function activateConsecutiveLossKillSwitch(input: {
  accountId: string;
  metadata: Record<string, string | number>;
  now: Date;
}): Promise<{ id: string; created: boolean }> {
  const existing = await db().engineKillSwitch.findFirst({
    where: {
      scope: "ACCOUNT",
      accountId: input.accountId,
      active: true,
      reasonCode: ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED,
    },
    select: { id: true },
  });
  if (existing) return { id: existing.id, created: false };

  const created = await db().engineKillSwitch.create({
    data: {
      scope: "ACCOUNT",
      accountId: input.accountId,
      active: true,
      reasonCode: ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED,
      reason: "Consecutive closed losses reached threshold; autonomous entries paused",
      metadata: input.metadata,
      activatedBy: null,
      activatedAt: input.now,
    },
    select: { id: true },
  });
  return { id: created.id, created: true };
}