import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2, type RuntimeTradingProfileSnapshot } from "@/lib/trading-engine/trading-profile";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    tradingProfile: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    tradingProfileVersion: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import {
  activateTradingProfileVersion,
  createDraftTradingProfileVersion,
  getEditableTradingProfile,
  getOrCreateActiveTradingProfile,
  getTradingProfileVersion,
  listTradingProfileVersions,
} from "@/lib/trading-engine/trading-profile-repository";

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  tradingProfile: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  tradingProfileVersion: {
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};

const profile = {
  id: "profile-1",
  userId: "user-1",
  accountId: "acct-1",
  name: DEFAULT_TRADING_PROFILE.name,
  activeVersionId: "version-1",
  createdAt: new Date("2026-09-04T12:00:00.000Z"),
  updatedAt: new Date("2026-09-04T12:00:00.000Z"),
};

const activeVersion = {
  id: "version-1",
  profileId: "profile-1",
  version: 1,
  status: "ACTIVE",
  schemaVersion: DEFAULT_TRADING_PROFILE.schemaVersion,
  config: DEFAULT_TRADING_PROFILE,
  createdBy: "user-1",
  activatedAt: new Date("2026-09-04T12:00:00.000Z"),
  archivedAt: null,
  createdAt: new Date("2026-09-04T12:00:00.000Z"),
};

describe("trading profile repository", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prismaMock.$transaction.mockImplementation(async (callback) => callback({
      tradingProfile: prismaMock.tradingProfile,
      tradingProfileVersion: prismaMock.tradingProfileVersion,
    }));
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      ...profile,
      activeVersion,
    });
    prismaMock.tradingProfile.update.mockResolvedValue(profile);
    prismaMock.tradingProfileVersion.findFirst.mockResolvedValue(null);
    prismaMock.tradingProfileVersion.create.mockImplementation(async (args) => ({
      ...activeVersion,
      ...args.data,
      createdAt: activeVersion.createdAt,
      activatedAt: args.data.activatedAt ?? null,
      archivedAt: args.data.archivedAt ?? null,
    }));
    prismaMock.tradingProfileVersion.update.mockImplementation(async (args) => ({
      ...activeVersion,
      id: args.where.id,
      ...args.data,
    }));
    prismaMock.tradingProfileVersion.updateMany.mockResolvedValue({ count: 1 });
  });

  it("prefers the latest saved draft when reading the editable profile", async () => {
    prismaMock.tradingProfileVersion.findFirst.mockResolvedValue({
      ...activeVersion,
      id: "version-2",
      version: 2,
      status: "DRAFT",
      activatedAt: null,
      config: {
        ...DEFAULT_TRADING_PROFILE,
        quality: { ...DEFAULT_TRADING_PROFILE.quality, minRewardRisk: 1 },
      },
    });

    const record = await getEditableTradingProfile({
      userId: "user-1",
      accountId: "acct-1",
      actorId: "user-1",
    });

    expect(prismaMock.tradingProfileVersion.findFirst).toHaveBeenCalledWith({
      where: { profileId: "profile-1", status: "DRAFT" },
      orderBy: { version: "desc" },
    });
    expect(record.version.id).toBe("version-2");
    expect(record.version.status).toBe("DRAFT");
    expect(record.snapshot.quality.minRewardRisk).toBe(1);
  });

  it("falls back to the active profile when no draft exists", async () => {
    prismaMock.tradingProfileVersion.findFirst.mockResolvedValue(null);

    const record = await getEditableTradingProfile({
      userId: "user-1",
      accountId: "acct-1",
      actorId: "user-1",
    });

    expect(record.version.id).toBe("version-1");
    expect(record.version.status).toBe("ACTIVE");
    expect(record.snapshot.quality.minRewardRisk).toBe(2);
  });

  it("archives any existing draft before saving a new editable draft", async () => {
    prismaMock.tradingProfileVersion.findFirst.mockResolvedValueOnce({ version: 2 });

    await createDraftTradingProfileVersion({
      userId: "user-1",
      accountId: "acct-1",
      actorId: "user-1",
      snapshot: {
        ...DEFAULT_TRADING_PROFILE,
        quality: { ...DEFAULT_TRADING_PROFILE.quality, minRewardRisk: 1.5 },
      },
    });

    expect(prismaMock.tradingProfileVersion.updateMany).toHaveBeenCalledWith({
      where: { profileId: "profile-1", status: "DRAFT" },
      data: { status: "ARCHIVED", archivedAt: expect.any(Date) },
    });
    expect(prismaMock.tradingProfileVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "DRAFT", version: 3 }),
    }));
  });

  it.each([
    { profileId: "profile-1", profileVersionId: "wrong-version" },
    { profileId: "wrong-profile", profileVersionId: "version-2" },
    { profileId: "profile-1", profileVersionId: "" },
    {},
  ])("rejects contradictory or missing stored identity before activation writes: %j", async (identity) => {
    prismaMock.tradingProfile.findFirst.mockResolvedValue(profile);
    prismaMock.tradingProfileVersion.findFirst.mockResolvedValue({
      ...activeVersion,
      id: "version-2",
      status: "DRAFT",
      config: identity,
    });

    await expect(activateTradingProfileVersion({
      userId: "user-1", accountId: "acct-1", versionId: "version-2",
    })).rejects.toThrow(/Profile snapshot/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.tradingProfileVersion.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.tradingProfileVersion.update).not.toHaveBeenCalled();
    expect(prismaMock.tradingProfile.update).not.toHaveBeenCalled();
  });

  it("archives all non-target versions when activating a draft", async () => {
    const draftVersion = {
      ...activeVersion,
      id: "version-2",
      version: 2,
      status: "DRAFT",
      activatedAt: null,
      config: {
        ...DEFAULT_TRADING_PROFILE,
        profileId: "profile-1",
        profileVersionId: "version-2",
        quality: { ...DEFAULT_TRADING_PROFILE.quality, minRewardRisk: 1.5 },
      },
    };
    prismaMock.tradingProfile.findFirst.mockResolvedValue(profile);
    prismaMock.tradingProfileVersion.findFirst.mockResolvedValue(draftVersion);
    prismaMock.tradingProfileVersion.update.mockResolvedValue({
      ...draftVersion,
      status: "ACTIVE",
      activatedAt: new Date("2026-09-04T12:05:00.000Z"),
      archivedAt: null,
    });
    prismaMock.tradingProfile.update.mockResolvedValue({ ...profile, activeVersionId: "version-2" });

    const record = await activateTradingProfileVersion({
      userId: "user-1",
      accountId: "acct-1",
      versionId: "version-2",
    });

    expect(prismaMock.tradingProfileVersion.updateMany).toHaveBeenCalledWith({
      where: { profileId: "profile-1", id: { not: "version-2" } },
      data: { status: "ARCHIVED", archivedAt: expect.any(Date) },
    });
    expect(prismaMock.tradingProfile.update).toHaveBeenCalledWith({
      where: { id: "profile-1" },
      data: { activeVersionId: "version-2" },
    });
    expect(record?.version.status).toBe("ACTIVE");
    expect(record?.snapshot.profileVersionId).toBe("version-2");
    expect(record?.snapshot.quality.minRewardRisk).toBe(1.5);
  });

  describe("version-aware persistence", () => {
    const v2Snapshot = {
      ...DEFAULT_TRADING_PROFILE_V2,
      profileId: profile.id,
      profileVersionId: "version-v2",
      name: profile.name,
      mandate: { ...DEFAULT_TRADING_PROFILE_V2.mandate, exclusionReasons: { pendingCorporateAction: false, recentSplitDays: 7, haltOrResumeAnomaly: false } },
      scanners: {
        ...DEFAULT_TRADING_PROFILE_V2.scanners,
        momentum: { ...DEFAULT_TRADING_PROFILE_V2.scanners.momentum, minSessionChangePct: 0.8, allowGapDownRecovery: false },
        regime: { ...DEFAULT_TRADING_PROFILE_V2.scanners.regime, proxySymbols: ["TEST.TO"], minBarsForClassification: 30 },
      },
      quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minScoreSupportive: 78, minScoreNeutral: 85, noEntriesHostile: false },
      observation: { ...DEFAULT_TRADING_PROFILE_V2.observation, barStateMachine: { baseWindowBars: 4, maxExtensions: 1, bar1FailureRiskMultiple: 0.7, bar2NoProgressMfeRMultiple: 0.3 } },
      risk: { ...DEFAULT_TRADING_PROFILE_V2.risk, absoluteRiskPerTradeCad: 22, consecutiveLossLockCount: 4, maxEntryGapAbsolutePct: 9, elevatedGapBandMinPct: 4, elevatedGapBandMaxPct: 9 },
    };
    const v2Version = { ...activeVersion, id: v2Snapshot.profileVersionId, schemaVersion: v2Snapshot.schemaVersion, config: v2Snapshot };

    it("reads active, editable draft, and requested v2 snapshots without coercion", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue({ ...profile, activeVersion: v2Version });
      expect((await getOrCreateActiveTradingProfile({ userId: "user-1", accountId: "acct-1" })).snapshot).toEqual(v2Snapshot);
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue({ ...v2Version, status: "DRAFT" });
      expect((await getEditableTradingProfile({ userId: "user-1", accountId: "acct-1" })).snapshot).toEqual(v2Snapshot);
      expect((await getTradingProfileVersion({ userId: "user-1", accountId: "acct-1", versionId: v2Version.id }))?.snapshot).toEqual(v2Snapshot);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("preserves all v2 fields and coherent new identity through draft creation and activation", async () => {
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValueOnce({ version: 1 });
      const draft = await createDraftTradingProfileVersion({ userId: "user-1", accountId: "acct-1", snapshot: v2Snapshot });
      const expected = { ...v2Snapshot, profileVersionId: draft.version.id };
      expect(draft.version.schemaVersion).toBe(v2Snapshot.schemaVersion);
      expect(draft.version.config).toEqual(expected);
      expect(draft.snapshot).toEqual(expected);
      expect(draft.version.id).not.toBe(v2Snapshot.profileVersionId);

      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue(draft.version);
      prismaMock.tradingProfileVersion.update.mockImplementation(async ({ data }) => ({ ...draft.version, ...data }));
      const activated = await activateTradingProfileVersion({ userId: "user-1", accountId: "acct-1", versionId: draft.version.id });
      expect(activated?.snapshot).toEqual(expected);
      expect(activated?.version.config).toEqual(expected);
      expect(activated?.version.schemaVersion).toBe(v2Snapshot.schemaVersion);
    });

    it("keeps untagged legacy v1 read migration", async () => {
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue({ ...activeVersion, config: { risk: { maxPositions: 2 } } });
      const record = await getTradingProfileVersion({ userId: "user-1", accountId: "acct-1", versionId: activeVersion.id });
      expect(record?.snapshot).toEqual({ ...DEFAULT_TRADING_PROFILE, profileId: profile.id, profileVersionId: activeVersion.id, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxPositions: 2 } });
    });

    it("creates new default profiles as v1", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue(null);
      vi.mocked(prisma.tradingProfile.create).mockResolvedValue(profile);
      const record = await getOrCreateActiveTradingProfile({ userId: "user-1", accountId: "acct-1" });
      expect(record.version.schemaVersion).toBe(DEFAULT_TRADING_PROFILE.schemaVersion);
      expect(record.snapshot).toEqual({ ...DEFAULT_TRADING_PROFILE, profileId: profile.id, profileVersionId: record.version.id });
    });

    const malformedV2 = { ...v2Snapshot, risk: { ...v2Snapshot.risk, absoluteRiskPerTradeCad: undefined } };
    it("rejects malformed v2 drafts before reads or writes", async () => {
      await expect(createDraftTradingProfileVersion({ userId: "user-1", accountId: "acct-1", snapshot: malformedV2 as unknown as RuntimeTradingProfileSnapshot })).rejects.toThrow();
      expect(prismaMock.tradingProfile.findFirst).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      { schemaVersion: v2Snapshot.schemaVersion, config: malformedV2 },
      { schemaVersion: DEFAULT_TRADING_PROFILE.schemaVersion, config: v2Snapshot },
      { schemaVersion: v2Snapshot.schemaVersion, config: { ...DEFAULT_TRADING_PROFILE, profileId: profile.id, profileVersionId: v2Version.id } },
      { schemaVersion: "trading-profile.v3", config: v2Snapshot },
      { schemaVersion: v2Snapshot.schemaVersion, config: { ...v2Snapshot, schemaVersion: "trading-profile.v3" } },
      { schemaVersion: v2Snapshot.schemaVersion, config: { ...v2Snapshot, schemaVersion: undefined } },
    ])("rejects malformed or inconsistent schemas on read and before activation writes: %j", async (overrides) => {
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue({ ...v2Version, ...overrides });
      await expect(getTradingProfileVersion({ userId: "user-1", accountId: "acct-1", versionId: v2Version.id })).rejects.toThrow();
      await expect(activateTradingProfileVersion({ userId: "user-1", accountId: "acct-1", versionId: v2Version.id })).rejects.toThrow();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(prismaMock.tradingProfileVersion.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.tradingProfileVersion.update).not.toHaveBeenCalled();
      expect(prismaMock.tradingProfile.update).not.toHaveBeenCalled();
    });

    it("keeps identity checks ahead of v2 activation writes", async () => {
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue({ ...v2Version, config: { ...v2Snapshot, profileVersionId: "wrong" } });
      await expect(activateTradingProfileVersion({ userId: "user-1", accountId: "acct-1", versionId: v2Version.id })).rejects.toThrow(/Profile snapshot/);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("listTradingProfileVersions", () => {
    it("returns null when the account has no trading profile yet", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue(null);

      const result = await listTradingProfileVersions({
        userId: "user-1",
        accountId: "acct-1",
      });

      expect(result).toBeNull();
      expect(prismaMock.tradingProfileVersion.findMany).not.toHaveBeenCalled();
    });

    it("returns profile metadata with versions sorted by descending number", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue(profile);
      prismaMock.tradingProfileVersion.findMany.mockResolvedValue([
        {
          id: "version-2",
          version: 2,
          status: "ARCHIVED",
          createdAt: new Date("2026-09-04T13:00:00.000Z"),
          activatedAt: null,
          archivedAt: new Date("2026-09-04T13:30:00.000Z"),
        },
        {
          id: "version-1",
          version: 1,
          status: "ACTIVE",
          createdAt: new Date("2026-09-04T12:00:00.000Z"),
          activatedAt: new Date("2026-09-04T12:00:00.000Z"),
          archivedAt: null,
        },
      ]);

      const result = await listTradingProfileVersions({
        userId: "user-1",
        accountId: "acct-1",
      });

      expect(prismaMock.tradingProfileVersion.findMany).toHaveBeenCalledWith({
        where: { profileId: "profile-1" },
        orderBy: { version: "desc" },
        select: {
          id: true,
          version: true,
          status: true,
          createdAt: true,
          activatedAt: true,
          archivedAt: true,
        },
      });
      expect(result?.profile.id).toBe("profile-1");
      expect(result?.versions).toHaveLength(2);
      expect(result?.versions[0]).toMatchObject({
        id: "version-2",
        number: 2,
        status: "ARCHIVED",
      });
      expect(result?.versions[1]).toMatchObject({
        id: "version-1",
        number: 1,
        status: "ACTIVE",
      });
    });

    it("derives updatedAt from the most recent of createdAt, activatedAt, and archivedAt", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue(profile);
      prismaMock.tradingProfileVersion.findMany.mockResolvedValue([
        {
          id: "version-3",
          version: 3,
          status: "DRAFT",
          createdAt: new Date("2026-09-04T14:00:00.000Z"),
          activatedAt: null,
          archivedAt: null,
        },
      ]);

      const result = await listTradingProfileVersions({
        userId: "user-1",
        accountId: "acct-1",
      });

      expect(result?.versions[0].updatedAt.toISOString()).toBe("2026-09-04T14:00:00.000Z");
    });
  });

  describe("getTradingProfileVersion", () => {
    it("returns the requested version's snapshot when it belongs to the resolved account", async () => {
      const draftVersion = {
        ...activeVersion,
        id: "version-2",
        version: 2,
        status: "DRAFT",
        activatedAt: null,
        config: {
          ...DEFAULT_TRADING_PROFILE,
          profileVersionId: "version-2",
          quality: { ...DEFAULT_TRADING_PROFILE.quality, minRewardRisk: 1.5 },
        },
      };
      prismaMock.tradingProfile.findFirst.mockResolvedValue(profile);
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue(draftVersion);

      const record = await getTradingProfileVersion({
        userId: "user-1",
        accountId: "acct-1",
        versionId: "version-2",
      });

      expect(prismaMock.tradingProfileVersion.findFirst).toHaveBeenCalledWith({
        where: { id: "version-2", profileId: "profile-1" },
      });
      expect(record?.version.id).toBe("version-2");
      expect(record?.version.status).toBe("DRAFT");
      expect(record?.snapshot.quality.minRewardRisk).toBe(1.5);
    });

    it("returns null when the version does not belong to the resolved account", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue(profile);
      prismaMock.tradingProfileVersion.findFirst.mockResolvedValue(null);

      const record = await getTradingProfileVersion({
        userId: "user-1",
        accountId: "acct-1",
        versionId: "missing",
      });

      expect(record).toBeNull();
    });

    it("returns null when the account has no trading profile", async () => {
      prismaMock.tradingProfile.findFirst.mockResolvedValue(null);
      prismaMock.tradingProfileVersion.findFirst.mockClear();

      const record = await getTradingProfileVersion({
        userId: "user-1",
        accountId: "acct-1",
        versionId: "version-1",
      });

      expect(record).toBeNull();
      expect(prismaMock.tradingProfileVersion.findFirst).not.toHaveBeenCalled();
    });
  });
});
