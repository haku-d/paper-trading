// ─────────────────────────────────────────────────────
// Order Monitor — background job that runs every 5 s
//
// Responsibilities:
//   • Poll pending LIMIT / STOP orders → fill if conditions met
//   • Expire DAY orders at/after 4:00 PM ET
//
// Designed for the Next.js instrumentation hook (Node.js runtime only).
// ─────────────────────────────────────────────────────

import { reconcileAutonomousPaperFills } from "@/lib/trading-engine/autonomous-fill-reconciler";
import { reconcilePaperAccountState } from "@/lib/trading-engine/paper-account-reconciliation";
import { runObservationWindowSweep } from "@/lib/trading-engine/observation-window";
import { runMomentumStopProtection } from "@/lib/trading-engine/momentum-exit-manager";
import {
  resolveTradingProfileSnapshot,
  DEFAULT_TRADING_PROFILE,
  ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID,
} from "@/lib/trading-engine/trading-profile";
import { getXtseSession, isXtseMarketOpen } from "@/lib/trading-engine/xtse-calendar";
import { prisma } from "@/lib/db";
import { orderDispatcher } from "./order-dispatcher";
import { fillEngine } from "./fill-engine";

let _interval: ReturnType<typeof setInterval> | null = null;
let _pollCount = 0;

const POLL_INTERVAL_MS = 5_000; // 5 seconds
const HEARTBEAT_EVERY_N_POLLS = 12; // log every ~60s by default
const PAPER_RECONCILIATION_INTERVAL_MS = 5 * 60_000;

type PaperReconciliationResult = Awaited<ReturnType<typeof reconcilePaperAccountState>>;
const paperReconciliationCache = new Map<string, { checkedAt: number; result: PaperReconciliationResult }>();
const paperReconciliationInFlight = new Map<string, Promise<PaperReconciliationResult>>();

async function reconcilePaperAccountIfDue(accountId: string): Promise<PaperReconciliationResult> {
  const now = Date.now();
  const cached = paperReconciliationCache.get(accountId);
  if (cached && now - cached.checkedAt < PAPER_RECONCILIATION_INTERVAL_MS) return cached.result;

  const existingRun = paperReconciliationInFlight.get(accountId);
  if (existingRun) return existingRun;

  const run = reconcilePaperAccountState({ accountId }).then((result) => {
    paperReconciliationCache.set(accountId, { checkedAt: Date.now(), result });
    return result;
  }).finally(() => {
    paperReconciliationInFlight.delete(accountId);
  });
  paperReconciliationInFlight.set(accountId, run);
  return run;
}

export type OrderMonitorOptions = {
  accountId?: string;
};

export async function runOrderMonitorTick(options: OrderMonitorOptions = {}): Promise<boolean> {
  const { accountId } = options;
  const marketOpen = isXtseMarketOpen();
  let allowPendingDispatch = true;
  if (accountId) {
    try {
      const reconciliation = await reconcilePaperAccountIfDue(accountId);
      allowPendingDispatch = !reconciliation.paused;
    } catch (err) {
      allowPendingDispatch = false;
      console.error("[OrderMonitor] Paper-account reconciliation failed; pending order dispatch paused:", err);
    }
  }
  if (!marketOpen) return false;

  try {
    const commissionConfig = await loadCommissionConfig(accountId);
    if (commissionConfig) {
      fillEngine.setCommissionConfig(commissionConfig);
    }
  } catch (err) {
    console.error("[OrderMonitor] Failed to load commission config:", err);
  }

  await reconcileAutonomousPaperFills({ accountId });

  let observationConfig: Awaited<ReturnType<typeof loadObservationConfig>> = null;
  try {
    observationConfig = await loadObservationConfig(accountId);
  } catch (err) {
    console.error("[OrderMonitor] Failed to load observation config:", err);
  }

  const forcedExitAt = observationConfig?.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID
    ? getXtseSession(new Date(), {
      cutoffMinutes: observationConfig.session.closeCutoffMinutes ?? 30,
    }).forcedExitAt
    : null;

  await runObservationWindowSweep({
    accountId,
    forcedExitAt,
    gateConfig: observationConfig?.observation.continuationGate ?? null,
    profitProtectionConfig: observationConfig?.observation.profitProtection ?? null,
    windowBars: observationConfig?.observation.windowBars ?? DEFAULT_TRADING_PROFILE.observation.windowBars,
    barIntervalMinutes: observationConfig?.observation.barIntervalMinutes ?? DEFAULT_TRADING_PROFILE.observation.barIntervalMinutes,
  });
  if (accountId && observationConfig?.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID) {
    await runMomentumStopProtection({ accountId });
  }
  if (allowPendingDispatch) {
    await orderDispatcher.processPendingNewOrders({ accountId });
  }
  await fillEngine.timeoutUnfilledEntryOrders({ accountId });
  await fillEngine.processPendingOrders(accountId);
  await fillEngine.expireDayOrders(accountId);

  return true;
}

export function startOrderMonitor(options: OrderMonitorOptions = {}): void {
  if (_interval) return; // already running (module hot-reload guard)

  const { accountId } = options;
  console.log("[OrderMonitor] Starting — polling every 5 s");

  _interval = setInterval(async () => {
    _pollCount += 1;
    try {
      const marketOpen = await runOrderMonitorTick(options);
      if (_pollCount % HEARTBEAT_EVERY_N_POLLS === 0) {
        console.log("[OrderMonitor] Heartbeat", {
          pollCount: _pollCount,
          accountId: accountId ?? null,
          marketOpen,
        });
      }
    } catch (err) {
      console.error("[OrderMonitor] Poll error:", err);
    }
  }, POLL_INTERVAL_MS);

  // Don't hold Node.js process open if everything else shuts down
  if (_interval.unref) _interval.unref();
}

export function stopOrderMonitor(): void {
  if (_interval) {
    clearInterval(_interval);
    _interval = null;
    _pollCount = 0;
    console.log("[OrderMonitor] Stopped");
  }
}

/**
 * Resolve the active profile's continuation-gate config once per poll. Returns
 * null when no active profile is found or the gate is disabled, in which case
 * the sweep skips gate evaluation entirely (fail-closed default).
 *
 * The poll cycle is every 5 seconds, so a single `findFirst` per poll is
 * acceptable overhead. Caching across polls would risk stale config after an
 * operator flips `enabled` mid-session.
 */
async function loadObservationConfig(accountId: string | undefined) {
  if (!accountId) return null;
  const account = await prisma.account.findUnique({
    where: { id: accountId },
    select: { userId: true },
  });
  if (!account) return null;
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId: account.userId, accountId },
    select: { activeVersion: { select: { config: true } } },
  });
  if (!profile?.activeVersion) return null;
  const resolved = resolveTradingProfileSnapshot(profile.activeVersion.config);
  return resolved;
}

/**
 * Resolve the active profile's commission config (per-share rate + per-fill
 * minimum) once per poll. Returned to the order monitor which pushes it into
 * `SimulatedFillEngine.setCommissionConfig` so subsequent fills price
 * commissions correctly.
 *
 * Profiles without explicit commission fields fall back to the schema defaults
 * (currently 0/0 = free), so missing fields are safe defaults rather than
 * a parsing failure.
 */
async function loadCommissionConfig(accountId: string | undefined) {
  if (!accountId) return null;
  const account = await prisma.account.findUnique({
    where: { id: accountId },
    select: { userId: true },
  });
  if (!account) return null;
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId: account.userId, accountId },
    select: { activeVersion: { select: { config: true } } },
  });
  if (!profile?.activeVersion) return null;
  const resolved = resolveTradingProfileSnapshot(profile.activeVersion.config);
  return {
    perShare: resolved.risk.commissionPerShare ?? 0,
    min: resolved.risk.commissionMin ?? 0,
  };
}
