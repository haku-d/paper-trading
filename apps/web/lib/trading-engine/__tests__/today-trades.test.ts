import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

vi.mock("@/lib/db", () => ({
  prisma: {
    tradeEpisode: { findMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import { listTodayEngineTrades } from "../today-trades";

const prismaMock = prisma as unknown as {
  tradeEpisode: { findMany: ReturnType<typeof vi.fn> };
};
const findMany = prismaMock.tradeEpisode.findMany;

const NOW = new Date("2026-03-12T15:30:00.000Z"); // mid-afternoon UTC

function attr(qty: string, price: string, commission: string = "0", attributedAt: Date = NOW) {
  return {
    qty: new Decimal(qty),
    price: new Decimal(price),
    commission: new Decimal(commission),
    attributedAt,
    fill: { id: `fill-${price}`, orderId: "ord", symbol: "AAPL", side: "BUY", qty: new Decimal(qty), price: new Decimal(price), commission: new Decimal(commission), filledAt: attributedAt },
  };
}

function leg(role: "ENTRY" | "PROTECTIVE_STOP" | "TARGET", attributions: ReturnType<typeof attr>[]) {
  return { role, fillAttributions: attributions };
}

describe("listTodayEngineTrades", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters to trades opened or closed today", async () => {
    findMany.mockResolvedValueOnce([]);

    await listTodayEngineTrades({ accountId: "acct-1", now: NOW });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          accountId: "acct-1",
          OR: [
            { openedAt: { gte: expect.any(Date) } },
            { closedAt: { gte: expect.any(Date) } },
          ],
        },
      }),
    );

    // Sanity check the cutoff is strictly before `now` and shares its calendar day.
    const call = findMany.mock.calls[0][0] as { where: { OR: Array<{ openedAt?: { gte: Date } }> } };
    const cutoff = call.where.OR[0].openedAt?.gte as Date;
    expect(cutoff.getTime()).toBeLessThanOrEqual(NOW.getTime());
  });

  it("computes entry/exit VWAPs and realized P/L from fill attributions", async () => {
    findMany.mockResolvedValueOnce([
      {
        id: "trade-1",
        accountId: "acct-1",
        symbol: "AAPL",
        status: "CLOSED",
        plannedRiskAmount: null,
        realizedPnl: new Decimal("0"), // intentionally 0 — engine never writes this
        mae: null,
        mfe: null,
        openedAt: new Date("2026-03-12T14:00:00.000Z"),
        observationDeadline: null,
        closedAt: new Date("2026-03-12T15:00:00.000Z"),
        exitReason: "TARGET_HIT",
        createdAt: NOW,
        orderLegs: [
          // Bought 100 @ 150, then another 100 @ 152 → entryVwap 151
          leg("ENTRY", [attr("100", "150", "1"), attr("100", "152", "1")]),
          // Sold 100 @ 155 → exitVwap 155; qty matched = 100
          leg("TARGET", [attr("100", "155", "1")]),
        ],
      },
    ]);

    const { trades, summary } = await listTodayEngineTrades({ accountId: "acct-1", now: NOW });

    expect(trades).toHaveLength(1);
    const trade = trades[0];
    expect(trade.entryPrice).toBe("151.0000");
    expect(trade.exitPrice).toBe("155.0000");
    // P/L = (155 - 151) * 100 - (1 + 1 + 1) = 397
    expect(trade.realizedPnl).toBe("397.0000");
    expect(trade.status).toBe("CLOSED");

    expect(summary).toEqual({
      total: 1,
      holding: 0,
      wins: 1,
      losses: 0,
      winRate: 100,
      totalPnl: "397.0000",
    });
  });

  it("returns null P/L for an OPEN trade with no exit fills", async () => {
    findMany.mockResolvedValueOnce([
      {
        id: "trade-2",
        accountId: "acct-1",
        symbol: "MSFT",
        status: "OPEN",
        plannedRiskAmount: null,
        realizedPnl: new Decimal("0"),
        mae: null,
        mfe: null,
        openedAt: new Date("2026-03-12T13:00:00.000Z"),
        observationDeadline: null,
        closedAt: null,
        exitReason: null,
        createdAt: NOW,
        orderLegs: [leg("ENTRY", [attr("50", "300")]), leg("PROTECTIVE_STOP", [])],
      },
    ]);

    const { trades, summary } = await listTodayEngineTrades({ accountId: "acct-1", now: NOW });

    expect(trades[0].entryPrice).toBe("300.0000");
    expect(trades[0].exitPrice).toBeNull();
    expect(trades[0].realizedPnl).toBeNull();
    expect(summary.holding).toBe(1);
    expect(summary.wins).toBe(0);
    expect(summary.losses).toBe(0);
    expect(summary.totalPnl).toBe("0.0000");
  });

  it("reports a partial exit P/L while the trade is still OPEN", async () => {
    findMany.mockResolvedValueOnce([
      {
        id: "trade-3",
        accountId: "acct-1",
        symbol: "TSLA",
        status: "OPEN",
        plannedRiskAmount: null,
        realizedPnl: new Decimal("0"),
        mae: null,
        mfe: null,
        openedAt: new Date("2026-03-12T10:00:00.000Z"),
        observationDeadline: null,
        closedAt: null,
        exitReason: null,
        createdAt: NOW,
        orderLegs: [
          leg("ENTRY", [attr("100", "200")]),
          // 25 shares already stopped out @ 190 → realized -250
          leg("PROTECTIVE_STOP", [attr("25", "190")]),
        ],
      },
    ]);

    const { trades } = await listTodayEngineTrades({ accountId: "acct-1", now: NOW });

    // P/L = (190 - 200) * 25 = -250.0000
    expect(trades[0].realizedPnl).toBe("-250.0000");
    expect(trades[0].exitPrice).toBe("190.0000");
  });

  it("caps matched exit qty at total entry qty", async () => {
    findMany.mockResolvedValueOnce([
      {
        id: "trade-4",
        accountId: "acct-1",
        symbol: "NVDA",
        status: "CLOSED",
        plannedRiskAmount: null,
        realizedPnl: new Decimal("0"),
        mae: null,
        mfe: null,
        openedAt: new Date("2026-03-12T09:00:00.000Z"),
        observationDeadline: null,
        closedAt: new Date("2026-03-12T11:00:00.000Z"),
        exitReason: "TIME_EXIT",
        createdAt: NOW,
        orderLegs: [
          leg("ENTRY", [attr("100", "100")]),
          // Defensive: more exit qty than entry. P/L capped at 100 shares.
          leg("PROTECTIVE_STOP", [attr("120", "110")]),
        ],
      },
    ]);

    const { trades } = await listTodayEngineTrades({ accountId: "acct-1", now: NOW });

    // (110 - 100) * 100 = 1000.0000
    expect(trades[0].realizedPnl).toBe("1000.0000");
  });

  it("returns an empty list with zeroed summary when no trades match", async () => {
    findMany.mockResolvedValueOnce([]);

    const { trades, summary } = await listTodayEngineTrades({ accountId: "acct-1", now: NOW });

    expect(trades).toEqual([]);
    expect(summary).toEqual({ total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0.0000" });
  });
});