import { Decimal } from "@prisma/client/runtime/library";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findUnique: vi.fn() },
    position: { findMany: vi.fn() },
    equitySnapshot: { findFirst: vi.fn() },
    engineKillSwitch: { findFirst: vi.fn(), create: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { ENGINE_DAILY_LOSS_LIMIT_EXCEEDED, monitorAccountDailyLoss } from "../daily-loss-monitor";
import { ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "../trading-profile";

const prismaMock = vi.mocked(prisma);
const marketDataMock = vi.mocked(marketDataService);
const accountFindUniqueMock = prismaMock.account.findUnique as ReturnType<typeof vi.fn>;
const positionFindManyMock = prismaMock.position.findMany as ReturnType<typeof vi.fn>;
const equitySnapshotFindFirstMock = prismaMock.equitySnapshot.findFirst as ReturnType<typeof vi.fn>;
const killSwitchFindFirstMock = prismaMock.engineKillSwitch.findFirst as ReturnType<typeof vi.fn>;
const killSwitchCreateMock = prismaMock.engineKillSwitch.create as ReturnType<typeof vi.fn>;
const getQuotesMock = marketDataMock.getQuotes as ReturnType<typeof vi.fn>;

function seedAccount() {
  accountFindUniqueMock.mockResolvedValue({
    id: "acct-1",
    cashBalance: new Decimal("100000.0000"),
    initialBalance: new Decimal("100000.0000"),
  } as never);
  positionFindManyMock.mockResolvedValue([]);
  equitySnapshotFindFirstMock.mockResolvedValue({ equity: new Decimal("100000.0000") });
  killSwitchFindFirstMock.mockResolvedValue(null);
  killSwitchCreateMock.mockResolvedValue({ id: "kill-1" });
  getQuotesMock.mockResolvedValue([]);
}

describe("monitorAccountDailyLoss", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedAccount();
  });

  it("skips when account is missing", async () => {
    accountFindUniqueMock.mockResolvedValue(null);

    await expect(monitorAccountDailyLoss({ accountId: "missing" })).resolves.toEqual({
      outcome: "SKIPPED",
      accountId: "missing",
      reason: "ACCOUNT_NOT_FOUND",
    });
  });

  it("uses the v3 profile's 3% daily-loss threshold by default", async () => {
    accountFindUniqueMock.mockResolvedValue({
      id: "acct-1",
      cashBalance: new Decimal("97000.0000"),
      initialBalance: new Decimal("100000.0000"),
    });

    const result = await monitorAccountDailyLoss({
      accountId: "acct-1",
      profile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
      now: new Date("2026-01-15T15:00:00.000Z"),
    });

    expect(result).toMatchObject({ outcome: "HALTED", thresholdPercent: 3, lossPercent: 3 });
    expect(killSwitchCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ reasonCode: ENGINE_DAILY_LOSS_LIMIT_EXCEEDED }),
    }));
  });

  it("does not halt below the configured daily loss threshold", async () => {
    accountFindUniqueMock.mockResolvedValue({
      id: "acct-1",
      cashBalance: new Decimal("98100.0000"),
      initialBalance: new Decimal("100000.0000"),
    });

    const result = await monitorAccountDailyLoss({
      accountId: "acct-1",
      thresholdPercent: 2,
      now: new Date("2026-01-15T15:00:00.000Z"),
    });

    expect(result).toMatchObject({
      outcome: "OK",
      baselineEquity: "100000.0000",
      currentEquity: "98100.0000",
      lossAmount: "1900.0000",
      thresholdPercent: 2,
    });
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });

  it("halts exactly at the configured daily loss threshold", async () => {
    accountFindUniqueMock.mockResolvedValue({
      id: "acct-1",
      cashBalance: new Decimal("98000.0000"),
      initialBalance: new Decimal("100000.0000"),
    });

    const result = await monitorAccountDailyLoss({
      accountId: "acct-1",
      thresholdPercent: 2,
      now: new Date("2026-01-15T15:00:00.000Z"),
    });

    expect(result).toMatchObject({ outcome: "HALTED", killSwitchId: "kill-1", created: true });
    expect(killSwitchCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        scope: "ACCOUNT",
        accountId: "acct-1",
        active: true,
        reasonCode: ENGINE_DAILY_LOSS_LIMIT_EXCEEDED,
        metadata: expect.objectContaining({
          baselineEquity: "100000.0000",
          currentEquity: "98000.0000",
          lossAmount: "2000.0000",
          lossPercent: 2,
          thresholdPercent: 2,
        }),
      }),
    }));
  });

  it("marks positions to market when computing current equity", async () => {
    accountFindUniqueMock.mockResolvedValue({
      id: "acct-1",
      cashBalance: new Decimal("1000.0000"),
      initialBalance: new Decimal("100000.0000"),
    });
    positionFindManyMock.mockResolvedValue([
      {
        symbol: "SHOP.TO",
        quantity: new Decimal("1000"),
        averageCost: new Decimal("100"),
        currentPrice: null,
        marketValue: null,
      },
    ]);
    getQuotesMock.mockResolvedValue([{ symbol: "SHOP.TO", price: 97 }]);

    const result = await monitorAccountDailyLoss({ accountId: "acct-1", thresholdPercent: 2 });

    expect(getQuotesMock).toHaveBeenCalledWith(["SHOP.TO"]);
    expect(result).toMatchObject({ outcome: "HALTED", currentEquity: "98000.0000", lossAmount: "2000.0000" });
  });

  it("reuses an active daily-loss kill switch instead of creating another", async () => {
    accountFindUniqueMock.mockResolvedValue({
      id: "acct-1",
      cashBalance: new Decimal("97000.0000"),
      initialBalance: new Decimal("100000.0000"),
    });
    killSwitchFindFirstMock.mockResolvedValue({ id: "existing-kill" });

    const result = await monitorAccountDailyLoss({ accountId: "acct-1", thresholdPercent: 2 });

    expect(result).toMatchObject({ outcome: "HALTED", killSwitchId: "existing-kill", created: false });
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });
});
