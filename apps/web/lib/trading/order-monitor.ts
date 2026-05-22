// ─────────────────────────────────────────────────────
// Order Monitor — background job that runs every 5 s
//
// Responsibilities:
//   • Poll pending LIMIT / STOP orders → fill if conditions met
//   • Expire DAY orders at/after 4:00 PM ET
//
// Designed for the Next.js instrumentation hook (Node.js runtime only).
// ─────────────────────────────────────────────────────

import { fillEngine } from "./fill-engine";

let _interval: ReturnType<typeof setInterval> | null = null;

const POLL_INTERVAL_MS = 5_000; // 5 seconds

export function startOrderMonitor(): void {
  if (_interval) return; // already running (module hot-reload guard)

  console.log("[OrderMonitor] Starting — polling every 5 s");

  _interval = setInterval(async () => {
    try {
      await fillEngine.processPendingOrders();
      await fillEngine.expireDayOrders();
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
    console.log("[OrderMonitor] Stopped");
  }
}
