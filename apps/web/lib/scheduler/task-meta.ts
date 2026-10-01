import type { AccountScheduledTaskType } from "./task-types";

export const TASK_HANDLER_META = {
  "account.order-monitor.tick": {
    label: "Order Monitor",
    description: "Monitors open orders and detects fills, cancellations, and rejections",
  },
  "account.equity-snapshot.tick": {
    label: "Equity Snapshots",
    description: "Records periodic account equity and position snapshots",
  },
  "account.live-account-sync.tick": {
    label: "Live Account Sync",
    description: "Syncs live account balances and positions from SnapTrade",
  },
  "account.watchlist-scan.tick": {
    label: "Watchlist Scanner",
    description: "Scans watchlists and generates trade signals",
  },
  "account.autonomous-paper-engine.tick": {
    label: "Autonomous Paper Engine",
    description: "Runs the autonomous paper trading engine with daily journal reports",
  },
} as const satisfies Record<AccountScheduledTaskType, { label: string; description: string }>;
