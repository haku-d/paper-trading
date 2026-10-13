import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    universeSnapshot: { upsert: vi.fn() },
    universeMembership: { upsert: vi.fn() },
  },
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { getOrCreateActiveTradingProfile } from "@/lib/trading-engine/trading-profile-repository";
import { ENGINE_EXCLUSION_REASON_CODES } from "@/lib/trading-engine/pipeline-contracts";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2, type TradingProfileSnapshot } from "@/lib/trading-engine/trading-profile";
import {
  buildPointInTimeUniverseSnapshot,
  buildUniverseSnapshotForActiveProfile,
  UniverseEvaluationInputSchema,
  EntryRecheckInputSchema,
  persistPointInTimeUniverseSnapshot,
  revalidateUniverseMembershipForEntry,
  type UniverseCandidateInput,
} from "@/lib/trading-engine/universe-snapshot";

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  universeSnapshot: { upsert: ReturnType<typeof vi.fn> };
  universeMembership: { upsert: ReturnType<typeof vi.fn> };
};

const profile: TradingProfileSnapshot = {
  ...DEFAULT_TRADING_PROFILE,
  profileId: "profile-1",
  profileVersionId: "profile-version-1",
};

const baseCandidate: UniverseCandidateInput = {
  instrumentId: "instrument-1",
  symbol: "shop.to",
  venue: "XTSE",
  currency: "CAD",
  securityType: "COMMON_SHARE",
  isEtf: false,
  tradingState: "ACTIVE",
  previousCloseCad: 12.6,
  adv20Shares: 500_000,
  medianDollarVolumeCad: 6_000_000,
  completedDailyBars: 20,
  dataCompletenessPct: 100,
  measuredAt: "2026-09-06T12:00:00.000Z",
};

function buildSnapshot(candidates: UniverseCandidateInput[]) {
  return buildPointInTimeUniverseSnapshot({
    userId: "user-1",
    accountId: "acct-1",
    sessionId: "session-1",
    venue: "XTSE",
    snapshotAt: "2026-09-06T12:45:00.000Z",
    dataVersion: "provider-session-v1",
    profile,
    candidates,
  });
}

describe("point-in-time universe snapshots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (callback) => callback({
      universeSnapshot: prismaMock.universeSnapshot,
      universeMembership: prismaMock.universeMembership,
    }));
    prismaMock.universeSnapshot.upsert.mockResolvedValue({ id: "snapshot-1" });
    prismaMock.universeMembership.upsert.mockResolvedValue({ id: "membership-1" });
  });

  it("preserves full v2 in universe and entry-recheck contracts", () => {
    const input = {
      userId: "user-1", accountId: "acct-1", sessionId: "session-1", venue: "XTSE",
      snapshotAt: "2026-09-06T12:45:00.000Z", dataVersion: "provider-session-v2",
      profile: DEFAULT_TRADING_PROFILE_V2, candidates: [baseCandidate],
    };
    const parsed = UniverseEvaluationInputSchema.parse(input);
    expect(parsed.profile).toEqual(DEFAULT_TRADING_PROFILE_V2);
    expect(buildPointInTimeUniverseSnapshot(parsed)).toMatchObject({
      profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
      thresholdValues: { minMedianDollarVolumeCad: DEFAULT_TRADING_PROFILE_V2.mandate.minMedianDollarVolumeCad },
    });
    const recheck = EntryRecheckInputSchema.parse({
      symbol: baseCandidate.symbol, profile: DEFAULT_TRADING_PROFILE_V2,
      asOf: input.snapshotAt,
      quote: { last: 12.6, bid: 12.59, ask: 12.61, tradingState: "ACTIVE", providerTs: input.snapshotAt, receivedAt: input.snapshotAt, qualityStatus: "VALID" },
    });
    expect(recheck.profile).toEqual(DEFAULT_TRADING_PROFILE_V2);
    expect(revalidateUniverseMembershipForEntry(recheck).passed).toBe(true);
  });

  it("evaluates profile-sourced mandate thresholds and records measured/threshold values", () => {
    const snapshot = buildSnapshot([
      baseCandidate,
      {
        ...baseCandidate,
        instrumentId: "instrument-2",
        symbol: "thin.to",
        previousCloseCad: 2.5,
        adv20Shares: 100_000,
        medianDollarVolumeCad: 1_000_000,
      },
    ]);

    expect(snapshot.profileVersionId).toBe("profile-version-1");
    expect(snapshot.thresholdValues).toEqual(expect.objectContaining({
      minPriceCad: 3,
      maxPriceCad: 30,
      minAdv20Shares: 300_000,
      minMedianDollarVolumeCad: 5_000_000,
      requiredDailyBars: 20,
    }));
    expect(snapshot.memberships).toHaveLength(2);
    expect(snapshot.memberships[0]?.symbol).toBe("SHOP.TO");
    expect(snapshot.memberships[0]?.included).toBe(true);
    expect(snapshot.memberships[1]).toEqual(expect.objectContaining({
      symbol: "THIN.TO",
      included: false,
      reasonCodes: [
        ENGINE_EXCLUSION_REASON_CODES.priceOutsideMandate,
        ENGINE_EXCLUSION_REASON_CODES.liquidityBelowAdv,
        ENGINE_EXCLUSION_REASON_CODES.liquidityBelowDollarVolume,
      ],
    }));
    expect(snapshot.memberships[1]?.measuredValues).toEqual(expect.objectContaining({
      previousCloseCad: 2.5,
      adv20Shares: 100_000,
      medianDollarVolumeCad: 1_000_000,
    }));
    expect(snapshot.memberships[1]?.thresholdValues).toBe(snapshot.thresholdValues);
  });

  it("records explainable exclusion reasons for mandate, history, completeness, and trading state", () => {
    const snapshot = buildSnapshot([{
      ...baseCandidate,
      symbol: "bad.to",
      venue: "XTSX",
      currency: "USD",
      securityType: "ETF",
      isEtf: true,
      tradingState: "HALTED",
      previousCloseCad: undefined,
      completedDailyBars: 12,
      dataCompletenessPct: 80,
    }]);

    expect(snapshot.memberships[0]?.included).toBe(false);
    expect(snapshot.memberships[0]?.reasonCodes).toEqual([
      ENGINE_EXCLUSION_REASON_CODES.venueNotAllowed,
      ENGINE_EXCLUSION_REASON_CODES.currencyNotCad,
      ENGINE_EXCLUSION_REASON_CODES.instrumentNotCommonShare,
      ENGINE_EXCLUSION_REASON_CODES.etfExcluded,
      ENGINE_EXCLUSION_REASON_CODES.priceOutsideMandate,
      ENGINE_EXCLUSION_REASON_CODES.historyInsufficient,
      ENGINE_EXCLUSION_REASON_CODES.tradingStateNotActive,
    ]);
    expect(snapshot.reasonSummary).toEqual(expect.objectContaining({
      [ENGINE_EXCLUSION_REASON_CODES.venueNotAllowed]: 1,
      [ENGINE_EXCLUSION_REASON_CODES.historyInsufficient]: 1,
    }));
  });

  it("is deterministic for replay regardless of input ordering", () => {
    const first = buildSnapshot([
      { ...baseCandidate, symbol: "zzz.to", instrumentId: "instrument-z" },
      { ...baseCandidate, symbol: "aaa.to", instrumentId: "instrument-a" },
    ]);
    const second = buildSnapshot([
      { ...baseCandidate, symbol: "aaa.to", instrumentId: "instrument-a" },
      { ...baseCandidate, symbol: "zzz.to", instrumentId: "instrument-z" },
    ]);

    expect(first.memberships.map((membership) => membership.symbol)).toEqual(["AAA.TO", "ZZZ.TO"]);
    expect(second).toEqual(first);
  });

  it("resolves the active profile version before universe evaluation", async () => {
    vi.mocked(getOrCreateActiveTradingProfile).mockResolvedValue({
      profile: { id: "profile-1" } as never,
      version: { id: "profile-version-1" } as never,
      snapshot: profile,
    });

    const snapshot = await buildUniverseSnapshotForActiveProfile({
      userId: "user-1",
      accountId: "acct-1",
      sessionId: "session-1",
      venue: "XTSE",
      snapshotAt: "2026-09-06T12:45:00.000Z",
      dataVersion: "provider-session-v1",
      candidates: [baseCandidate],
    });

    expect(getOrCreateActiveTradingProfile).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-1" });
    expect(snapshot.profileVersionId).toBe("profile-version-1");
  });

  it("persists snapshots and memberships idempotently", async () => {
    const snapshot = buildSnapshot([baseCandidate]);

    await persistPointInTimeUniverseSnapshot(snapshot);

    expect(prismaMock.universeSnapshot.upsert).toHaveBeenCalledWith({
      where: {
        accountId_sessionId_profileVersionId: {
          accountId: "acct-1",
          sessionId: "session-1",
          profileVersionId: "profile-version-1",
        },
      },
      create: expect.objectContaining({
        userId: "user-1",
        accountId: "acct-1",
        profileVersionId: "profile-version-1",
        thresholdValues: snapshot.thresholdValues,
        reasonSummary: snapshot.reasonSummary,
      }),
      update: expect.objectContaining({
        dataVersion: "provider-session-v1",
        thresholdValues: snapshot.thresholdValues,
        reasonSummary: snapshot.reasonSummary,
      }),
    });
    expect(prismaMock.universeMembership.upsert).toHaveBeenCalledWith({
      where: { snapshotId_symbol: { snapshotId: "snapshot-1", symbol: "SHOP.TO" } },
      create: expect.objectContaining({
        snapshotId: "snapshot-1",
        symbol: "SHOP.TO",
        included: true,
        measuredValues: snapshot.memberships[0]?.measuredValues,
        thresholdValues: snapshot.memberships[0]?.thresholdValues,
      }),
      update: expect.objectContaining({ included: true }),
    });
  });

  it("revalidates current price, spread, freshness, and halt state before entry", () => {
    const passing = revalidateUniverseMembershipForEntry({
      symbol: "shop.to",
      profile,
      asOf: "2026-09-06T14:00:05.000Z",
      quote: {
        bid: 12.59,
        ask: 12.61,
        last: 12.6,
        tradingState: "ACTIVE",
        providerTs: "2026-09-06T14:00:00.000Z",
        receivedAt: "2026-09-06T14:00:05.000Z",
        qualityStatus: "VALID",
      },
    });

    expect(passing.passed).toBe(true);
    expect(passing.measuredValues.spreadBps).toBeCloseTo(15.87, 2);

    const failing = revalidateUniverseMembershipForEntry({
      symbol: "shop.to",
      profile,
      asOf: "2026-09-06T14:16:00.000Z",
      quote: {
        bid: 12.5,
        ask: 12.7,
        last: 31,
        tradingState: "HALTED",
        providerTs: "2026-09-06T14:00:00.000Z",
        receivedAt: "2026-09-06T14:00:05.000Z",
        qualityStatus: "QUARANTINED",
      },
    });

    expect(failing.passed).toBe(false);
    expect(failing.reasonCodes).toEqual(expect.arrayContaining([
      ENGINE_EXCLUSION_REASON_CODES.dataStaleOrInvalid,
      ENGINE_EXCLUSION_REASON_CODES.priceOutsideMandate,
      ENGINE_EXCLUSION_REASON_CODES.tradingStateNotActive,
    ]));
  });
});
