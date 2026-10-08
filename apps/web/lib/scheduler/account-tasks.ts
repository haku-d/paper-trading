import { prisma } from "@/lib/db";
import { accountTaskKey, type AccountScheduledTaskType } from "./task-types";
import { ensureRecurringTask, setAccountTasksEnabled } from "./task-queue";

export const DEFAULT_ACCOUNT_TASK_INTERVALS_MS: Record<AccountScheduledTaskType, number> = {
  "account.order-monitor.tick": 5_000,
  "account.equity-snapshot.tick": 15 * 60_000,
  "account.live-account-sync.tick": 5 * 60_000,
  "account.autonomous-paper-engine.tick": 60_000,
};

type AccountDelegate = {
  findFirst(args: unknown): Promise<{ id: string; userId: string; mode?: string } | null>;
  findMany(args: unknown): Promise<Array<{ id: string; userId: string; mode?: string }>>;
};

type ScheduledTaskDelegate = {
  updateMany(args: unknown): Promise<{ count: number }>;
};

function accountDelegate(): AccountDelegate {
  return (prisma as unknown as { account: AccountDelegate }).account;
}

function scheduledTaskDelegate(): ScheduledTaskDelegate {
  return (prisma as unknown as { scheduledTask: ScheduledTaskDelegate }).scheduledTask;
}

async function disableLegacyWatchlistScanTask(input: { userId: string; accountId: string }): Promise<number> {
  const result = await scheduledTaskDelegate().updateMany({
    where: {
      userId: input.userId,
      accountId: input.accountId,
      type: "account.watchlist-scan.tick",
    },
    data: {
      enabled: false,
      lockedAt: null,
      lockedBy: null,
    },
  });
  return result.count;
}

export async function ensureAccountExecutionTasks(input: {
  userId: string;
  accountId: string;
  orderDispatch?: boolean;
  equitySnapshots?: boolean;
  liveAccountSync?: boolean;
  shadowScanner?: boolean;
  autonomousPaperEngine?: boolean;
  autonomousPaperStartTime?: string;
  autonomousPaperStartTimezone?: string;
  runAt?: Date;
}) {
  const orderDispatch = input.orderDispatch ?? true;
  const equitySnapshots = input.equitySnapshots ?? true;
  const liveAccountSync = input.liveAccountSync ?? true;
  const scannerEnabled = Boolean(input.shadowScanner || input.autonomousPaperEngine);
  const baseTypes: AccountScheduledTaskType[] = [];
  const disabledTypes: AccountScheduledTaskType[] = [];

  if (orderDispatch) {
    baseTypes.push("account.order-monitor.tick");
  } else {
    disabledTypes.push("account.order-monitor.tick");
  }
  if (equitySnapshots) {
    baseTypes.push("account.equity-snapshot.tick");
  } else {
    disabledTypes.push("account.equity-snapshot.tick");
  }
  if (liveAccountSync) {
    baseTypes.push("account.live-account-sync.tick");
  } else {
    disabledTypes.push("account.live-account-sync.tick");
  }
  if (scannerEnabled) {
    baseTypes.push("account.autonomous-paper-engine.tick");
  } else {
    disabledTypes.push("account.autonomous-paper-engine.tick");
  }
  const tasks = baseTypes.map((type) => ensureRecurringTask({
    type,
    userId: input.userId,
    accountId: input.accountId,
    intervalMs: DEFAULT_ACCOUNT_TASK_INTERVALS_MS[type],
    singletonKey: accountTaskKey({ userId: input.userId, accountId: input.accountId, type }),
    payload: type === "account.autonomous-paper-engine.tick"
      ? {
        autonomousPaperEngine: Boolean(input.autonomousPaperEngine),
        ...(input.autonomousPaperStartTime ? { autonomousPaperStartTime: input.autonomousPaperStartTime } : {}),
        ...(input.autonomousPaperStartTimezone ? { autonomousPaperStartTimezone: input.autonomousPaperStartTimezone } : {}),
      }
      : null,
    runAt: input.runAt,
    enabled: true,
  }));

  return Promise.all([
    ...tasks,
    setAccountTasksEnabled({
      userId: input.userId,
      accountId: input.accountId,
      enabled: false,
      types: disabledTypes,
    }),
    disableLegacyWatchlistScanTask({
      userId: input.userId,
      accountId: input.accountId,
    }),
  ]);
}

export async function enableAccountExecutionTasks(input: Parameters<typeof ensureAccountExecutionTasks>[0]) {
  return ensureAccountExecutionTasks(input);
}

export async function disableAccountExecutionTasks(input: {
  userId: string;
  accountId: string;
}) {
  return setAccountTasksEnabled({
    userId: input.userId,
    accountId: input.accountId,
    enabled: false,
  });
}

export async function reconcileScheduledAccountTasks(input: {
  orderDispatch?: boolean;
  equitySnapshots?: boolean;
  liveAccountSync?: boolean;
  shadowScanner?: boolean;
  autonomousPaperEngine?: boolean;
  runAt?: Date;
} = {}) {
  const accounts = await accountDelegate().findMany({
    where: { active: true },
    select: { id: true, userId: true, mode: true },
  });

  for (const account of accounts) {
    await ensureAccountExecutionTasks({
      userId: account.userId,
      accountId: account.id,
      orderDispatch: input.orderDispatch ?? true,
      equitySnapshots: input.equitySnapshots ?? true,
      liveAccountSync: input.liveAccountSync ?? true,
      shadowScanner: input.shadowScanner ?? false,
      autonomousPaperEngine: input.autonomousPaperEngine ?? false,
      runAt: input.runAt,
    });
  }

  return accounts.length;
}

export async function assertUserAccount(input: {
  userId: string;
  accountId: string;
}) {
  return accountDelegate().findFirst({
    where: {
      id: input.accountId,
      userId: input.userId,
      active: true,
    },
    select: { id: true, userId: true, mode: true },
  });
}
