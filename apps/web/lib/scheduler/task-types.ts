export const SCHEDULED_TASK_STATUSES = [
  "scheduled",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;

export type ScheduledTaskStatus = (typeof SCHEDULED_TASK_STATUSES)[number];

export const ACCOUNT_SCHEDULED_TASK_TYPES = [
  "account.order-monitor.tick",
  "account.equity-snapshot.tick",
  "account.live-account-sync.tick",
  "account.watchlist-scan.tick",
  "account.autonomous-paper-engine.tick",
] as const;

export type AccountScheduledTaskType = (typeof ACCOUNT_SCHEDULED_TASK_TYPES)[number];
export type ScheduledTaskType = AccountScheduledTaskType;

export function isScheduledTaskType(value: unknown): value is ScheduledTaskType {
  return typeof value === "string" && ACCOUNT_SCHEDULED_TASK_TYPES.includes(value as AccountScheduledTaskType);
}

export function isAccountScheduledTaskType(value: unknown): value is AccountScheduledTaskType {
  return isScheduledTaskType(value);
}

export function accountTaskKey(input: {
  userId: string;
  accountId: string;
  type: AccountScheduledTaskType;
}) {
  return `system:user:${input.userId}:account:${input.accountId}:${input.type}`;
}

export type ScheduledTaskPayload = Record<string, unknown> | null;

export type ScheduledTaskRecord = {
  id: string;
  type: string;
  status: string;
  enabled: boolean;
  userId: string;
  accountId: string | null;
  payload: unknown;
  runAt: Date;
  intervalMs: number | null;
  lockedAt: Date | null;
  lockedBy: string | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  singletonKey: string | null;
  createdAt: Date;
  updatedAt: Date;
};
