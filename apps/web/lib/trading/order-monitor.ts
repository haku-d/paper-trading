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
import { runObservationWindowSweep } from "@/lib/trading-engine/observation-window";
import { orderDispatcher } from "./order-dispatcher";
import { fillEngine } from "./fill-engine";

let _interval: ReturnType<typeof setInterval> | null = null;
let _pollCount = 0;

const POLL_INTERVAL_MS = 5_000; // 5 seconds
const HEARTBEAT_EVERY_N_POLLS = 12; // log every ~60s by default

export type OrderMonitorOptions = {
  accountId?: string;
};

export function startOrderMonitor(options: OrderMonitorOptions = {}): void {
  if (_interval) return; // already running (module hot-reload guard)

  const { accountId } = options;
  console.log("[OrderMonitor] Starting — polling every 5 s");

  _interval = setInterval(async () => {
    _pollCount += 1;
    try {
      await reconcileAutonomousPaperFills({ accountId });
      await runObservationWindowSweep({ accountId });
      await orderDispatcher.processPendingNewOrders({ accountId });
      await fillEngine.processPendingOrders(accountId);
      await fillEngine.expireDayOrders(accountId);
      if (_pollCount % HEARTBEAT_EVERY_N_POLLS === 0) {
        console.log("[OrderMonitor] Heartbeat", { pollCount: _pollCount, accountId: accountId ?? null });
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
