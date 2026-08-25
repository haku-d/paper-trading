import { startEquitySnapshotter, stopEquitySnapshotter } from "./lib/trading/equity-snapshotter";
import { startLiveAccountSyncer, stopLiveAccountSyncer } from "./lib/trading/live-account-syncer";
import { startOrderMonitor, stopOrderMonitor } from "./lib/trading/order-monitor";

export function registerNodeInstrumentation() {
  startOrderMonitor();
  startEquitySnapshotter();
  startLiveAccountSyncer();
}

export function cleanupNodeInstrumentation() {
  stopEquitySnapshotter();
  stopOrderMonitor();
  stopLiveAccountSyncer();
}
