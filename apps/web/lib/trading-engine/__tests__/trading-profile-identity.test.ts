import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_TRADING_PROFILE, TradingProfileSnapshotV2Schema } from "../trading-profile";
import { assertTradingProfileIdentity, unwrapTradingProfileImport } from "../trading-profile-identity";
import { resolveReplayProfile } from "../day-replay-cli";
import { resolveProfile } from "../backtest-cli";
import { resolveV2ReplayProfile } from "../v2-chart-signal-day-replay";

const historical = JSON.parse(readFileSync("trading-profile/v37.json", "utf8"));

describe("profile identity", () => {
  it("preserves bare snapshots and override-only imports", () => {
    expect(unwrapTradingProfileImport(DEFAULT_TRADING_PROFILE)).toBe(DEFAULT_TRADING_PROFILE);
    const overrides = { name: "Research" };
    expect(unwrapTradingProfileImport({ profile: overrides })).toBe(overrides);
  });

  it("accepts an envelope with matching opaque version IDs", () => {
    expect(unwrapTradingProfileImport({
      profile: DEFAULT_TRADING_PROFILE,
      version: { id: DEFAULT_TRADING_PROFILE.profileVersionId, number: 1 },
    })).toBe(DEFAULT_TRADING_PROFILE);
  });

  it("rejects historical v37's v36 envelope without correcting it", () => {
    expect(() => unwrapTradingProfileImport(historical)).toThrow(/profileVersionId.*version.id/);
    expect(historical.profile.profileVersionId).toBe("v37-local-3pos-2pct");
    expect(historical.version.id).toBe("v36-local-3pos-2pct");
  });

  it.each([null, {}, { id: "" }])("rejects malformed version metadata: %j", (version) => {
    expect(() => unwrapTradingProfileImport({ profile: DEFAULT_TRADING_PROFILE, version })).toThrow(/version.id/);
  });

  it.each([undefined, "", "another-version"])("rejects missing or contradictory snapshot version ID: %j", (profileVersionId) => {
    expect(() => unwrapTradingProfileImport({
      profile: { ...DEFAULT_TRADING_PROFILE, profileVersionId },
      version: { id: "version-1" },
    })).toThrow();
  });

  it("rejects a contradictory owning profile without interpreting names or version numbers", () => {
    expect(() => assertTradingProfileIdentity(DEFAULT_TRADING_PROFILE, {
      profileId: "another-profile", profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
    })).toThrow(/profileId.*profile.id/);
  });

  it.each([resolveReplayProfile, resolveProfile, resolveV2ReplayProfile])("checks identity before a file loader normalizes the snapshot", (load) => {
    expect(() => load("trading-profile/v37.json")).toThrow(/profileVersionId.*version.id/);
  });

  it("keeps the successor a valid, identity-coherent, non-active copy of v37 settings", () => {
    const successor = JSON.parse(readFileSync("trading-profile/v38-identity-draft.json", "utf8"));
    expect(unwrapTradingProfileImport(successor)).toBe(successor.profile);
    expect(TradingProfileSnapshotV2Schema.safeParse(successor.profile).success).toBe(true);
    expect(successor.version).toEqual({
      id: "v38-local-3pos-2pct", number: 38, status: "DRAFT", activatedAt: null, archivedAt: null,
    });
    const { profileVersionId: oldId, name: oldName, ...oldSettings } = historical.profile;
    const { profileVersionId: newId, name: newName, ...newSettings } = successor.profile;
    expect(newSettings).toEqual(oldSettings);
    expect(newId).toBe("v38-local-3pos-2pct");
    expect(newName).toBe("Default TSX intraday paper profile v38 (identity-only draft)");
    expect(oldId).toBe("v37-local-3pos-2pct");
    expect(oldName).toBe("Default TSX intraday paper profile v36");
    expect(resolveV2ReplayProfile("trading-profile/v38-identity-draft.json").risk).toEqual(historical.profile.risk);
  });
});
