// ─────────────────────────────────────────────────────
// Equity Snapshotter — records equity every 15 minutes
//
// Called from instrumentation hook on server start.
// ─────────────────────────────────────────────────────

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";

let _interval: ReturnType<typeof setInterval> | null = null;
const INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

function isMarketHours(): boolean {
  const now = new Date();
  const etStr = now.toLocaleString("en-US", { timeZone: "America/New_York" });
  const et = new Date(etStr);
  const day = et.getDay(); // 0=Sun, 6=Sat
  const hour = et.getHours();
  const min = et.getMinutes();
  const totalMins = hour * 60 + min;
  // Mon-Fri, 9:30 AM ET = 570, 4:00 PM ET = 960
  return day >= 1 && day <= 5 && totalMins >= 570 && totalMins < 960;
}

async function recordSnapshots(): Promise<void> {
  if (!isMarketHours()) return;

  const accounts = await prisma.account.findMany({
    where: { mode: "SANDBOX", active: true },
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
    } catch (err) {
      console.error(`[EquitySnapshotter] Failed for account ${account.id}:`, err);
    }
  }
}

export function startEquitySnapshotter(): void {
  if (_interval) return;
  console.log("[EquitySnapshotter] Starting — recording every 15 min during market hours");
  _interval = setInterval(async () => {
    try { await recordSnapshots(); }
    catch (err) { console.error("[EquitySnapshotter] Error:", err); }
  }, INTERVAL_MS);
  if (_interval.unref) _interval.unref();
}

export function stopEquitySnapshotter(): void {
  if (_interval) { clearInterval(_interval); _interval = null; }
}
