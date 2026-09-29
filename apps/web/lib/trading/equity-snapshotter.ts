// ─────────────────────────────────────────────────────
// Equity Snapshotter — records equity every 15 minutes
//
// Called from instrumentation hook on server start.
// ─────────────────────────────────────────────────────

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { monitorAccountDailyLoss } from "@/lib/trading-engine/daily-loss-monitor";
import { isXtseMarketOpen } from "@/lib/trading-engine/xtse-calendar";

let _interval: ReturnType<typeof setInterval> | null = null;
const INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

export type EquitySnapshotterOptions = {
  accountId?: string;
};

export async function recordSnapshots(options: EquitySnapshotterOptions = {}): Promise<void> {
  if (!isXtseMarketOpen()) return;

  const { accountId } = options;
  const accounts = await prisma.account.findMany({
    where: {
      ...(accountId ? { id: accountId } : {}),
      active: true,
    },
  });

  for (const account of accounts) {
    try {
      const positions = await prisma.position.findMany({
        where: { accountId: account.id },
      });

      let marketValue = 0;
      if (positions.length > 0) {
        const symbols = positions.map((p) => p.symbol);
        const quotes = await marketDataService.getQuotes(symbols);
        const quoteMap = new Map(quotes.map((q) => [q.symbol, q.price]));
        for (const p of positions) {
          const price = quoteMap.get(p.symbol) ?? Number(p.currentPrice ?? p.averageCost);
          marketValue += price * Number(p.quantity);
        }
      }

      const cash = Number(account.cashBalance);
      const equity = cash + marketValue;

      await prisma.equitySnapshot.create({
        data: {
          accountId: account.id,
          equity,
          cash,
          marketValue,
          snapshotAt: new Date(),
        },
      });

      const monitorResult = await monitorAccountDailyLoss({ accountId: account.id });
      if (monitorResult.outcome === "HALTED") {
        console.warn("[EquitySnapshotter] Daily loss limit breached; account entries paused", {
          accountId: account.id,
          killSwitchId: monitorResult.killSwitchId,
          lossPercent: monitorResult.lossPercent,
          thresholdPercent: monitorResult.thresholdPercent,
          created: monitorResult.created,
        });
      }
    } catch (err) {
      console.error(`[EquitySnapshotter] Failed for account ${account.id}:`, err);
    }
  }
}

export function startEquitySnapshotter(options: EquitySnapshotterOptions = {}): void {
  if (_interval) return;
  console.log("[EquitySnapshotter] Starting — recording every 15 min during market hours");
  _interval = setInterval(async () => {
    try { await recordSnapshots(options); }
    catch (err) { console.error("[EquitySnapshotter] Error:", err); }
  }, INTERVAL_MS);
  if (_interval.unref) _interval.unref();
}

export function stopEquitySnapshotter(): void {
  if (_interval) { clearInterval(_interval); _interval = null; }
}
