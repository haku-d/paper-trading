import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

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
} from "@/lib/trading-engine/trading-profile-repository";

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  tradingProfile: {
    findFirst: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  tradingProfileVersion: {
    findFirst: ReturnType<typeof vi.fn>;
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

  it("archives all non-target versions when activating a draft", async () => {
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
});
