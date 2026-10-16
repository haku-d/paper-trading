import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnprotectedPositionIssues: vi.fn(),
  publishEngineAlert: vi.fn(),
  findFirstKillSwitch: vi.fn(),
  activateEngineKillSwitch: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { engineKillSwitch: { findFirst: mocks.findFirstKillSwitch } },
}));
vi.mock("@/lib/trading-engine/reconciliation", () => ({
  findUnprotectedPositionIssues: mocks.findUnprotectedPositionIssues,
  publishEngineAlert: mocks.publishEngineAlert,
}));
vi.mock("@/lib/trading-engine/risk-reservations", () => ({
  activateEngineKillSwitch: mocks.activateEngineKillSwitch,
}));

import { reconcilePaperAccountState } from "@/lib/trading-engine/paper-account-reconciliation";

const issue = {
  type: "UNPROTECTED_POSITION" as const,
  severity: "page" as const,
  accountId: "acct-1",
  symbol: "SHOP.TO",
  tradeId: "trade-1",
  reasonCode: "ENGINE_UNPROTECTED_POSITION",
  message: "Open trade trade-1 has shares without protective stop coverage",
  measured: { unprotectedQty: "5.00000000" },
};
const now = new Date("2026-10-15T15:00:00.000Z");

describe("reconcilePaperAccountState", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUnprotectedPositionIssues.mockResolvedValue([]);
    mocks.findFirstKillSwitch.mockResolvedValue(null);
    mocks.activateEngineKillSwitch.mockResolvedValue({ id: "kill-1" });
    mocks.publishEngineAlert.mockResolvedValue({ id: "alert-1" });
  });

  it("does not pause an account without a detected protection mismatch", async () => {
    await expect(reconcilePaperAccountState({ accountId: "acct-1", now })).resolves.toEqual({
      issueCount: 0,
      paused: false,
    });
    expect(mocks.activateEngineKillSwitch).not.toHaveBeenCalled();
    expect(mocks.publishEngineAlert).not.toHaveBeenCalled();
  });

  it("activates one account kill switch and publishes an alert for an unprotected paper trade", async () => {
    mocks.findUnprotectedPositionIssues.mockResolvedValue([issue]);

    await expect(reconcilePaperAccountState({ accountId: "acct-1", now })).resolves.toEqual({
      issueCount: 1,
      paused: true,
    });

    expect(mocks.activateEngineKillSwitch).toHaveBeenCalledWith(expect.objectContaining({
      scope: "ACCOUNT",
      accountId: "acct-1",
      reasonCode: "ENGINE_RECONCILIATION_REQUIRED",
    }));
    expect(mocks.publishEngineAlert).toHaveBeenCalledWith(expect.objectContaining({
      issue,
      correlationId: expect.stringContaining("acct-1"),
      now,
    }));
  });

  it("does not create duplicate reconciliation kill switches", async () => {
    mocks.findUnprotectedPositionIssues.mockResolvedValue([issue]);
    mocks.findFirstKillSwitch.mockResolvedValue({ id: "existing-kill" });

    await reconcilePaperAccountState({ accountId: "acct-1", now });

    expect(mocks.activateEngineKillSwitch).not.toHaveBeenCalled();
    expect(mocks.publishEngineAlert).toHaveBeenCalledTimes(1);
  });
});
