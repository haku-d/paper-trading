import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRADING_PROFILE,
  DEFAULT_TRADING_PROFILE_V2,
  RuntimeTradingProfileSnapshotSchema,
  resolveRuntimeTradingProfileSnapshot,
} from "@/lib/trading-engine/trading-profile";

describe("runtime trading profile resolver", () => {
  it("keeps v1 defaults and legacy override migration", () => {
    expect(resolveRuntimeTradingProfileSnapshot()).toEqual(DEFAULT_TRADING_PROFILE);
    expect(resolveRuntimeTradingProfileSnapshot(DEFAULT_TRADING_PROFILE)).toEqual(DEFAULT_TRADING_PROFILE);
    expect(resolveRuntimeTradingProfileSnapshot({ risk: { maxPositions: 2 } })).toEqual({
      ...DEFAULT_TRADING_PROFILE,
      risk: { ...DEFAULT_TRADING_PROFILE.risk, maxPositions: 2 },
    });
  });

  it("preserves the v2 schema tag and every field", () => {
    expect(resolveRuntimeTradingProfileSnapshot(DEFAULT_TRADING_PROFILE_V2)).toEqual(DEFAULT_TRADING_PROFILE_V2);
    expect(RuntimeTradingProfileSnapshotSchema.parse(DEFAULT_TRADING_PROFILE_V2)).toEqual(DEFAULT_TRADING_PROFILE_V2);
  });

  it.each(["trading-profile.v3", "", null, 2])("rejects unsupported schema tags: %j", (schemaVersion) => {
    expect(() => resolveRuntimeTradingProfileSnapshot({ ...DEFAULT_TRADING_PROFILE, schemaVersion })).toThrow();
    expect(RuntimeTradingProfileSnapshotSchema.safeParse({ ...DEFAULT_TRADING_PROFILE, schemaVersion }).success).toBe(false);
  });

  it.each([
    ["mandate", "exclusionReasons"],
    ["scanners", "regime"],
    ["quality", "minScoreSupportive"],
    ["quality", "minScoreNeutral"],
    ["quality", "noEntriesHostile"],
    ["observation", "barStateMachine"],
    ["risk", "absoluteRiskPerTradeCad"],
    ["risk", "consecutiveLossLockCount"],
    ["risk", "maxEntryGapAbsolutePct"],
    ["risk", "elevatedGapBandMinPct"],
    ["risk", "elevatedGapBandMaxPct"],
  ])("does not fabricate missing v2 fields: %s.%s", (section, field) => {
    const input = structuredClone(DEFAULT_TRADING_PROFILE_V2) as unknown as Record<string, Record<string, unknown>>;
    delete input[section][field];
    expect(() => resolveRuntimeTradingProfileSnapshot(input)).toThrow();
    expect(RuntimeTradingProfileSnapshotSchema.safeParse(input).success).toBe(false);
  });

  it.each(["minSessionChangePct", "allowGapDownRecovery"])("does not fabricate missing v2 momentum fields: %s", (field) => {
    const input = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    delete (input.scanners.momentum as Record<string, unknown>)[field];
    expect(() => resolveRuntimeTradingProfileSnapshot(input)).toThrow();
    expect(RuntimeTradingProfileSnapshotSchema.safeParse(input).success).toBe(false);
  });

  it("rejects v1 snapshots merely relabeled as v2", () => {
    expect(() => resolveRuntimeTradingProfileSnapshot({
      ...DEFAULT_TRADING_PROFILE,
      schemaVersion: DEFAULT_TRADING_PROFILE_V2.schemaVersion,
    })).toThrow();
  });

  it("rejects v2 cross-constraint violations rather than falling back to defaults", () => {
    expect(() => resolveRuntimeTradingProfileSnapshot({
      ...DEFAULT_TRADING_PROFILE_V2,
      risk: { ...DEFAULT_TRADING_PROFILE_V2.risk, elevatedGapBandMinPct: 10 },
    })).toThrow();
  });
});
