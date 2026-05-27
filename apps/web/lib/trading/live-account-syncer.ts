import { prisma } from "@/lib/db";
import { snapTradeService } from "@/lib/services/snaptrade";

let _interval: ReturnType<typeof setInterval> | null = null;
const INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

async function syncAllLiveAccounts(): Promise<void> {
  const liveAccounts = await prisma.account.findMany({
    where: { mode: "LIVE", active: true },
    include: { snapTradeCxn: true },
  });

  if (liveAccounts.length === 0) return;

  console.log(`[LiveAccountSyncer] Syncing ${liveAccounts.length} live account(s)`);

  await Promise.allSettled(
    liveAccounts.map((acct) => {
      if (!acct.snapTradeCxn) return Promise.resolve();
      return snapTradeService.syncAccount(acct.userId, acct.id);
    }),
  );
}

export function startLiveAccountSyncer(): void {
  if (_interval) return;
  console.log("[LiveAccountSyncer] Starting — syncing every 5 min");
  syncAllLiveAccounts().catch(console.error);
  _interval = setInterval(async () => {
    try {
      await syncAllLiveAccounts();
    } catch (err) {
      console.error("[LiveAccountSyncer] Error:", err);
    }
  }, INTERVAL_MS);
  // Allow Node.js to exit cleanly without waiting for the interval
  if (typeof _interval === "object" && _interval !== null && "unref" in _interval) {
    (_interval as NodeJS.Timeout).unref();
  }
}

export function stopLiveAccountSyncer(): void {
  if (_interval) {
    clearInterval(_interval);
    _interval = null;
  }
}
