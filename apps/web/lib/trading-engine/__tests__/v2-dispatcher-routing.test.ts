import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enabled: false,
  profile: vi.fn(),
  v1: vi.fn(),
  v2: vi.fn(),
}));

vi.mock("../trading-profile", () => ({
  get STRATEGY_V2_ENABLED() { return mocks.enabled; },
  TRADING_PROFILE_V2_SCHEMA_VERSION: "trading-profile.v2",
}));
vi.mock("../trading-profile-repository", () => ({ getOrCreateActiveTradingProfile: mocks.profile }));
vi.mock("../autonomous-chart-signal-runner", () => ({ runAutonomousChartSignalForSymbol: mocks.v1 }));
vi.mock("../v2-runner-integration", () => ({ runV2AutonomousChartSignalForSymbol: mocks.v2 }));

import { runAutonomousChartSignalDispatcher } from "../v2-dispatcher";
import type { TradingProfileRecord } from "../trading-profile-repository";

const options = {
  userId: "user-1", accountId: "acct-1", symbol: "SHOP.TO",
  asOf: new Date("2026-01-15T15:00:00.000Z"),
};

function profile(schemaVersion: string, version = 38) {
  return {
    profile: { id: "profile-1", userId: options.userId, accountId: options.accountId },
    version: { id: `version-${version}`, version },
    snapshot: { schemaVersion },
  };
}

describe("dispatcher routing gate and profile attribution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enabled = false;
    vi.spyOn(console, "debug").mockImplementation(() => {});
    mocks.v1.mockResolvedValue({ outcome: "NO_SIGNAL", symbol: options.symbol });
    mocks.v2.mockResolvedValue({ outcome: "ENTRY_CREATED", symbol: options.symbol });
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [false, "trading-profile.v1", "v1"],
    [false, "trading-profile.v2", "v1"],
    [true, "trading-profile.v1", "v1"],
    [true, "trading-profile.v2", "v2"],
  ] as const)("flag=%s schema=%s selects %s", async (enabled, schema, selectedVersion) => {
    mocks.enabled = enabled;
    const selectedProfile = profile(schema);
    mocks.profile.mockResolvedValue(selectedProfile);
    const runner = selectedVersion === "v2" ? mocks.v2 : mocks.v1;

    const result = await runAutonomousChartSignalDispatcher(options);

    expect(runner).toHaveBeenCalledExactlyOnceWith({ ...options, runtimeProfile: selectedProfile });
    expect(runner.mock.calls[0][0].runtimeProfile).toBe(selectedProfile);
    expect(selectedVersion === "v2" ? mocks.v1 : mocks.v2).not.toHaveBeenCalled();
    expect(result).toBe(await runner.mock.results[0].value);
    expect(mocks.profile).toHaveBeenCalledExactlyOnceWith({ userId: options.userId, accountId: options.accountId });
    expect(console.debug).toHaveBeenCalledWith("[StrategyDispatcher] Selected strategy version", {
      userId: options.userId, accountId: options.accountId, symbol: options.symbol,
      profileId: "profile-1", profileVersionId: "version-38", profileVersion: 38,
      strategyV2Enabled: enabled, activeProfileSchemaVersion: schema,
      isV2Schema: schema === "trading-profile.v2", selectedVersion,
    });
  });

  it("logs the same profile used for selection even if the next read would change", async () => {
    mocks.enabled = true;
    const selectedProfile = profile("trading-profile.v2", 38);
    mocks.profile.mockResolvedValueOnce(selectedProfile)
      .mockResolvedValue(profile("trading-profile.v1", 39));

    await runAutonomousChartSignalDispatcher(options);

    expect(mocks.profile).toHaveBeenCalledTimes(1);
    expect(mocks.v2).toHaveBeenCalledExactlyOnceWith({ ...options, runtimeProfile: selectedProfile });
    expect(mocks.v2.mock.calls[0][0].runtimeProfile).toBe(selectedProfile);
    expect(console.debug).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      selectedVersion: "v2", profileVersionId: "version-38", profileVersion: 38,
      activeProfileSchemaVersion: "trading-profile.v2",
    }));
  });

  it.each([
    [false, "trading-profile.v2", true, "v1"],
    [true, "trading-profile.v1", true, "v1"],
    [true, "trading-profile.v2", false, "v1"],
    [true, "trading-profile.v2", true, "v2"],
  ] as const)("flag=%s schema=%s override=%s selects %s", async (enabled, schema, useV2Strategy, selectedVersion) => {
    mocks.enabled = enabled;
    const selectedProfile = profile(schema);
    mocks.profile.mockResolvedValue(selectedProfile);

    await runAutonomousChartSignalDispatcher({ ...options, useV2Strategy });

    const runner = selectedVersion === "v2" ? mocks.v2 : mocks.v1;
    expect(runner).toHaveBeenCalledExactlyOnceWith({ ...options, useV2Strategy, runtimeProfile: selectedProfile });
    expect(selectedVersion === "v2" ? mocks.v1 : mocks.v2).not.toHaveBeenCalled();
    expect(mocks.profile).toHaveBeenCalledTimes(1);
  });

  it.each(["userId", "accountId"] as const)("rejects a selected profile with mismatched %s", async (field) => {
    const selectedProfile = profile("trading-profile.v2");
    selectedProfile.profile[field] = "other-owner";
    mocks.profile.mockResolvedValue(selectedProfile);

    expect(await runAutonomousChartSignalDispatcher(options)).toEqual({
      outcome: "BLOCKED", symbol: options.symbol, reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"],
    });
    expect(mocks.profile).toHaveBeenCalledTimes(1);
    expect(mocks.v1).not.toHaveBeenCalled();
    expect(mocks.v2).not.toHaveBeenCalled();
  });

  it.each(["trading-profile.v1", "trading-profile.v2"])("uses a supplied pinned %s record without lookup", async (schema) => {
    mocks.enabled = true;
    const pinned = profile(schema) as TradingProfileRecord;
    const runner = schema === "trading-profile.v2" ? mocks.v2 : mocks.v1;
    await runAutonomousChartSignalDispatcher({ ...options, runtimeProfile: pinned });
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(runner).toHaveBeenCalledExactlyOnceWith({ ...options, runtimeProfile: pinned });
    expect(runner.mock.calls[0][0].runtimeProfile).toBe(pinned);
  });

  it.each([
    [false, true, "v1"],
    [true, false, "v1"],
    [true, true, "v2"],
  ] as const)("supplied v2 record preserves flag=%s override=%s routing to %s", async (enabled, useV2Strategy, selectedVersion) => {
    mocks.enabled = enabled;
    const pinned = profile("trading-profile.v2") as TradingProfileRecord;
    await runAutonomousChartSignalDispatcher({ ...options, runtimeProfile: pinned, useV2Strategy });
    const runner = selectedVersion === "v2" ? mocks.v2 : mocks.v1;
    expect(runner).toHaveBeenCalledExactlyOnceWith({ ...options, runtimeProfile: pinned, useV2Strategy });
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(selectedVersion === "v2" ? mocks.v1 : mocks.v2).not.toHaveBeenCalled();
  });

  it.each(["userId", "accountId"] as const)("validates supplied pinned %s without lookup", async (field) => {
    const pinned = profile("trading-profile.v2") as TradingProfileRecord;
    pinned.profile[field] = "other-owner";
    expect(await runAutonomousChartSignalDispatcher({ ...options, runtimeProfile: pinned })).toEqual({
      outcome: "BLOCKED", symbol: options.symbol, reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"],
    });
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.v1).not.toHaveBeenCalled();
    expect(mocks.v2).not.toHaveBeenCalled();
  });

  it("blocks missing accounts before profile lookup or runner calls", async () => {
    expect(await runAutonomousChartSignalDispatcher({ ...options, accountId: null })).toEqual({
      outcome: "BLOCKED", symbol: options.symbol, reasonCodes: ["ACCOUNT_REQUIRED"],
    });
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.v1).not.toHaveBeenCalled();
    expect(mocks.v2).not.toHaveBeenCalled();
  });
});
