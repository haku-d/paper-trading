import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    marketSession: { findFirst: vi.fn() },
    dailyRiskState: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    engineKillSwitch: { findFirst: vi.fn(), create: vi.fn() },
  },
}));

vi.mock("@/lib/trading-engine/xtse-calendar", () => ({
  getXtseSession: vi.fn(),
}));

import { prisma } from "@/lib/db";
import {
  DEFAULT_CONSECUTIVE_LOSS_THRESHOLD,
  ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED,
  monitorAccountConsecutiveLosses,
  shouldHaltForConsecutiveLosses,
  updateConsecutiveLosses,
} from "@/lib/trading-engine/consecutive-loss-monitor";
import { getXtseSession } from "@/lib/trading-engine/xtse-calendar";

const prismaMock = vi.mocked(prisma);
const getXtseSessionMock = vi.mocked(getXtseSession);

const marketSessionFindFirstMock = prismaMock.marketSession.findFirst as ReturnType<typeof vi.fn>;
const dailyRiskStateFindUniqueMock = prismaMock.dailyRiskState.findUnique as ReturnType<typeof vi.fn>;
const dailyRiskStateCreateMock = prismaMock.dailyRiskState.create as ReturnType<typeof vi.fn>;
const dailyRiskStateUpdateMock = prismaMock.dailyRiskState.update as ReturnType<typeof vi.fn>;
const killSwitchFindFirstMock = prismaMock.engineKillSwitch.findFirst as ReturnType<typeof vi.fn>;
const killSwitchCreateMock = prismaMock.engineKillSwitch.create as ReturnType<typeof vi.fn>;

const TRADING_NOW = new Date("2026-01-15T15:30:00.000Z"); // 10:30 ET, mid-session

function seedSession() {
  getXtseSessionMock.mockReturnValue({
    venue: "XTSE",
    timezone: "America/Toronto",
    sessionDate: "2026-01-15",
    status: "OPEN",
    reason: null,
    isMarketDay: true,
    isOpen: true,
    isEarlyClose: false,
    openAt: new Date("2026-01-15T14:30:00.000Z"),
    closeAt: new Date("2026-01-15T21:00:00.000Z"),
    entryOpenAt: new Date("2026-01-15T14:40:00.000Z"),
    entryCloseAt: new Date("2026-01-15T20:30:00.000Z"),
    forcedExitAt: new Date("2026-01-15T20:30:00.000Z"),
  });
  marketSessionFindFirstMock.mockResolvedValue({ id: "session-1" });
}

function seedRiskState(consecutiveLosses: number) {
  dailyRiskStateFindUniqueMock.mockResolvedValue({
    id: "risk-1",
    accountId: "acct-1",
    sessionId: "session-1",
    consecutiveLosses,
  });
  killSwitchFindFirstMock.mockResolvedValue(null);
  killSwitchCreateMock.mockResolvedValue({ id: "kill-1" });
}

describe("consecutive-loss-monitor: shouldHaltForConsecutiveLosses (pure)", () => {
  it("returns true when consecutiveLosses >= threshold", () => {
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 3, threshold: 3 })).toBe(true);
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 4, threshold: 3 })).toBe(true);
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 10, threshold: 3 })).toBe(true);
  });

  it("returns false when consecutiveLosses < threshold", () => {
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 0, threshold: 3 })).toBe(false);
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 1, threshold: 3 })).toBe(false);
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 2, threshold: 3 })).toBe(false);
  });

  it("boundary: exactly at threshold → HALT (>=)", () => {
    expect(shouldHaltForConsecutiveLosses({ consecutiveLosses: 3, threshold: 3 })).toBe(true);
  });

  it("default threshold is 3 (v2 §3.3)", () => {
    expect(DEFAULT_CONSECUTIVE_LOSS_THRESHOLD).toBe(3);
  });
});

describe("consecutive-loss-monitor: monitorAccountConsecutiveLosses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedSession();
  });

  it.each([
    ["2026-01-15T15:30:00.000Z", "2026-01-15"],
    ["2026-01-16T00:30:00.000Z", "2026-01-15"],
    ["2026-09-22T00:30:00.000Z", "2026-09-21"],
  ])("queries the Toronto calendar day at UTC midnight for %s", async (timestamp, sessionDate) => {
    const calendar = await vi.importActual<typeof import("@/lib/trading-engine/xtse-calendar")>("@/lib/trading-engine/xtse-calendar");
    const now = new Date(timestamp);
    getXtseSessionMock.mockReturnValueOnce(calendar.getXtseSession(now));
    seedRiskState(0);
    expect(await monitorAccountConsecutiveLosses({ accountId: "acct-1", now })).toMatchObject({ outcome: "OK" });
    expect(marketSessionFindFirstMock).toHaveBeenCalledWith({
      where: { venue: "XTSE", sessionDate: new Date(`${sessionDate}T00:00:00.000Z`) },
      select: { id: true },
    });
  });

  it("R-17 example: 3 consecutive losses → HALT, even if daily P&L not at -$100", async () => {
    seedRiskState(3);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("HALTED");
    if (result.outcome === "HALTED") {
      expect(result.consecutiveLosses).toBe(3);
      expect(result.threshold).toBe(3);
      expect(result.killSwitchId).toBe("kill-1");
      expect(result.created).toBe(true);
    }
    expect(killSwitchCreateMock).toHaveBeenCalledTimes(1);
  });

  it("creates kill switch with the v2 reason code", async () => {
    seedRiskState(3);
    await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(killSwitchCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reasonCode: ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED,
          active: true,
          scope: "ACCOUNT",
        }),
      })
    );
  });

  it("returns OK when consecutiveLosses < threshold (e.g., 2 losses)", async () => {
    seedRiskState(2);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("OK");
    if (result.outcome === "OK") {
      expect(result.consecutiveLosses).toBe(2);
      expect(result.threshold).toBe(3);
    }
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });

  it("returns OK when no losses today", async () => {
    seedRiskState(0);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("OK");
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });

  it("reuses existing kill switch (does not create a duplicate)", async () => {
    seedRiskState(3);
    killSwitchFindFirstMock.mockResolvedValue({ id: "existing-kill" });
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("HALTED");
    if (result.outcome === "HALTED") {
      expect(result.killSwitchId).toBe("existing-kill");
      expect(result.created).toBe(false);
    }
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });

  it("skips when no market session found for current time", async () => {
    marketSessionFindFirstMock.mockResolvedValue(null);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("SKIPPED");
    if (result.outcome === "SKIPPED") {
      expect(result.reason).toBe("SESSION_NOT_FOUND");
    }
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });

  it("skips when no DailyRiskState row for the session yet", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue(null);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("SKIPPED");
    if (result.outcome === "SKIPPED") {
      expect(result.reason).toBe("RISK_STATE_MISSING");
    }
    expect(killSwitchCreateMock).not.toHaveBeenCalled();
  });

  it("halts exactly at a custom threshold", async () => {
    seedRiskState(5);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", threshold: 5, now: TRADING_NOW });
    expect(result.outcome).toBe("HALTED");
    if (result.outcome === "HALTED") {
      expect(result.consecutiveLosses).toBe(5);
      expect(result.threshold).toBe(5);
    }
  });

  it("custom threshold lower than default — fires earlier", async () => {
    seedRiskState(2);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", threshold: 2, now: TRADING_NOW });
    expect(result.outcome).toBe("HALTED");
  });

  it("independence: 3 consecutive losses but daily P&L not at -$100 → still halts (R-17)", async () => {
    // R-17: "This rule applies even if realized P&L has not reached -$100."
    // We test this by ensuring the consecutive-loss monitor does NOT consult
    // daily P&L at all — it only checks the count.
    seedRiskState(3);
    // The risk state has consecutiveLosses=3, but the daily P&L is not
    // even queried by the consecutive-loss monitor.
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("HALTED");
    // Verify the dailyRiskState was queried (but not equitySnapshot, which is
    // a daily-loss-monitor concern).
    expect(dailyRiskStateFindUniqueMock).toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  updateConsecutiveLosses (write path called by trade-close)
// ─────────────────────────────────────────────────────────────────────────────

describe("consecutive-loss-monitor: updateConsecutiveLosses (write path)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loss: increments consecutiveLosses by 1", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue({
      id: "risk-1",
      accountId: "acct-1",
      sessionId: "session-1",
      consecutiveLosses: 2,
    });
    dailyRiskStateUpdateMock.mockResolvedValue({ id: "risk-1" });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: -25,
    });
    expect(result.consecutiveLosses).toBe(3);
    expect(result.resetToZero).toBe(false);
    expect(dailyRiskStateUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "risk-1" },
        data: { consecutiveLosses: 3 },
      })
    );
  });

  it("win: resets consecutiveLosses to 0", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue({
      id: "risk-1",
      accountId: "acct-1",
      sessionId: "session-1",
      consecutiveLosses: 2,
    });
    dailyRiskStateUpdateMock.mockResolvedValue({ id: "risk-1" });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: 18.5,
    });
    expect(result.consecutiveLosses).toBe(0);
    expect(result.resetToZero).toBe(true);
  });

  it("breakeven trade: treated as a win (resets)", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue({
      id: "risk-1",
      accountId: "acct-1",
      sessionId: "session-1",
      consecutiveLosses: 2,
    });
    dailyRiskStateUpdateMock.mockResolvedValue({ id: "risk-1" });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: 0,
    });
    expect(result.consecutiveLosses).toBe(0);
  });

  it("no existing risk state: creates with consecutiveLosses=1 (first loss)", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue(null);
    dailyRiskStateCreateMock.mockResolvedValue({ id: "risk-new" });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: -10,
    });
    expect(result.consecutiveLosses).toBe(1);
    expect(dailyRiskStateCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-1",
          sessionId: "session-1",
          consecutiveLosses: 1,
        }),
      })
    );
  });

  it("no existing risk state, win: creates with consecutiveLosses=0", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue(null);
    dailyRiskStateCreateMock.mockResolvedValue({ id: "risk-new" });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: 5,
    });
    expect(result.consecutiveLosses).toBe(0);
  });

  it("accepts string realizedPnl", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue({
      id: "risk-1",
      accountId: "acct-1",
      sessionId: "session-1",
      consecutiveLosses: 1,
    });
    dailyRiskStateUpdateMock.mockResolvedValue({ id: "risk-1" });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: "-12.50",
    });
    expect(result.consecutiveLosses).toBe(2);
  });

  it("non-finite realizedPnl: leaves counter unchanged (defensive)", async () => {
    dailyRiskStateFindUniqueMock.mockResolvedValue({
      id: "risk-1",
      accountId: "acct-1",
      sessionId: "session-1",
      consecutiveLosses: 2,
    });
    const result = await updateConsecutiveLosses({
      accountId: "acct-1",
      sessionId: "session-1",
      realizedPnl: "not-a-number",
    });
    // Counter unchanged. Neither update nor create is called.
    expect(result.consecutiveLosses).toBe(2);
    expect(result.resetToZero).toBe(false);
    expect(dailyRiskStateUpdateMock).not.toHaveBeenCalled();
    expect(dailyRiskStateCreateMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Integration with the daily-loss monitor (R-17 independence)
// ─────────────────────────────────────────────────────────────────────────────

describe("consecutive-loss-monitor: independence from daily-loss monitor (R-17)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedSession();
  });

  it("consecutive-loss kill switch can be active while daily P&L is OK", async () => {
    // 3 consecutive losses → consecutive kill switch fires
    seedRiskState(3);
    const result = await monitorAccountConsecutiveLosses({ accountId: "acct-1", now: TRADING_NOW });
    expect(result.outcome).toBe("HALTED");
    // The daily-loss monitor is not consulted here. Independence verified.
  });

  it("exposes a distinct reason code from the daily-loss monitor", () => {
    expect(ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED).toBe("ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED");
    // Distinct from the existing daily-loss reason code.
    expect(ENGINE_CONSECUTIVE_LOSS_LIMIT_EXCEEDED).not.toBe("ENGINE_DAILY_LOSS_LIMIT_EXCEEDED");
  });
});