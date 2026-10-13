import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma, type TradingProfile, type TradingProfileVersion } from "@prisma/client";
import { prisma } from "@/lib/db";
import { assertTradingProfileIdentity } from "./trading-profile-identity";
import {
  DEFAULT_TRADING_PROFILE,
  resolveRuntimeTradingProfileSnapshot,
  TradingProfileSchemaVersionSchema,
  TRADING_PROFILE_SCHEMA_VERSION,
  TRADING_PROFILE_V2_SCHEMA_VERSION,
  type RuntimeTradingProfileSnapshot,
} from "./trading-profile";

type ProfileWithActiveVersion = TradingProfile & {
  activeVersion: TradingProfileVersion | null;
};

export type TradingProfileRecord = {
  profile: TradingProfile;
  version: TradingProfileVersion;
  snapshot: RuntimeTradingProfileSnapshot;
};

export type TradingProfileVersionSummary = {
  id: string;
  number: number;
  status: TradingProfileVersion["status"];
  createdAt: Date;
  activatedAt: Date | null;
  archivedAt: Date | null;
  updatedAt: Date;
};

function pickMostRecent(...dates: Array<Date | null | undefined>): Date {
  let latest: Date | null = null;
  for (const candidate of dates) {
    if (!candidate) continue;
    if (!latest || candidate.getTime() > latest.getTime()) {
      latest = candidate;
    }
  }
  return latest ?? new Date(0);
}

function snapshotFromVersion(profile: TradingProfile, version: TradingProfileVersion): RuntimeTradingProfileSnapshot {
  const schemaVersion = TradingProfileSchemaVersionSchema.parse(version.schemaVersion);
  const config = z.object({
    schemaVersion: TradingProfileSchemaVersionSchema.optional(),
  }).passthrough().parse(version.config);
  // Only legacy v1 configs may omit their tag during migration.
  if (config.schemaVersion !== schemaVersion && !(config.schemaVersion === undefined && schemaVersion === TRADING_PROFILE_SCHEMA_VERSION)) {
    throw new z.ZodError([{
      code: z.ZodIssueCode.custom,
      path: ["schemaVersion"],
      message: "Profile snapshot schemaVersion does not match version.schemaVersion.",
    }]);
  }
  const snapshot = schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION
    ? resolveRuntimeTradingProfileSnapshot(config)
    : config;
  return resolveRuntimeTradingProfileSnapshot({
    ...snapshot,
    profileId: profile.id,
    profileVersionId: version.id,
    name: profile.name,
  });
}

function buildVersionConfig(input: RuntimeTradingProfileSnapshot, profileId: string, versionId: string, name: string): Prisma.InputJsonObject {
  return resolveRuntimeTradingProfileSnapshot({
    ...input,
    profileId,
    profileVersionId: versionId,
    name,
  }) as unknown as Prisma.InputJsonObject;
}

function defaultVersionConfig(profileId: string, versionId: string): Prisma.InputJsonObject {
  return buildVersionConfig(DEFAULT_TRADING_PROFILE, profileId, versionId, DEFAULT_TRADING_PROFILE.name);
}

export async function getOrCreateActiveTradingProfile(params: {
  userId: string;
  accountId: string;
  actorId?: string;
}): Promise<TradingProfileRecord> {
  const existing = await prisma.tradingProfile.findFirst({
    where: { userId: params.userId, accountId: params.accountId },
    include: { activeVersion: true },
    orderBy: { createdAt: "asc" },
  });

  if (existing?.activeVersion) {
    return {
      profile: existing,
      version: existing.activeVersion,
      snapshot: snapshotFromVersion(existing, existing.activeVersion),
    };
  }

  return prisma.$transaction(async (tx) => {
    const profile = existing ?? await tx.tradingProfile.create({
      data: {
        userId: params.userId,
        accountId: params.accountId,
        name: DEFAULT_TRADING_PROFILE.name,
      },
    });
    const latest = await tx.tradingProfileVersion.findFirst({
      where: { profileId: profile.id },
      orderBy: { version: "desc" },
      select: { version: true },
    });

    const versionId = randomUUID();
    const version = await tx.tradingProfileVersion.create({
      data: {
        id: versionId,
        profileId: profile.id,
        version: (latest?.version ?? 0) + 1,
        status: "ACTIVE",
        schemaVersion: TRADING_PROFILE_SCHEMA_VERSION,
        config: defaultVersionConfig(profile.id, versionId),
        createdBy: params.actorId ?? params.userId,
        activatedAt: new Date(),
      },
    });

    const updatedProfile = await tx.tradingProfile.update({
      where: { id: profile.id },
      data: { activeVersionId: version.id },
    });

    return {
      profile: updatedProfile,
      version,
      snapshot: snapshotFromVersion(updatedProfile, version),
    };
  });
}

export async function listTradingProfileVersions(params: {
  userId: string;
  accountId: string;
}): Promise<{ profile: TradingProfile; versions: TradingProfileVersionSummary[] } | null> {
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId: params.userId, accountId: params.accountId },
  });
  if (!profile) return null;

  const versions = await prisma.tradingProfileVersion.findMany({
    where: { profileId: profile.id },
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

  return {
    profile,
    versions: versions.map((row) => {
      const updatedAt = pickMostRecent(row.createdAt, row.activatedAt, row.archivedAt);
      return {
        id: row.id,
        number: row.version,
        status: row.status,
        createdAt: row.createdAt,
        activatedAt: row.activatedAt,
        archivedAt: row.archivedAt,
        updatedAt,
      };
    }),
  };
}

export async function getEditableTradingProfile(params: {
  userId: string;
  accountId: string;
  actorId?: string;
}): Promise<TradingProfileRecord> {
  const activeRecord = await getOrCreateActiveTradingProfile(params);
  const draftVersion = await prisma.tradingProfileVersion.findFirst({
    where: { profileId: activeRecord.profile.id, status: "DRAFT" },
    orderBy: { version: "desc" },
  });

  if (!draftVersion) return activeRecord;

  return {
    profile: activeRecord.profile,
    version: draftVersion,
    snapshot: snapshotFromVersion(activeRecord.profile, draftVersion),
  };
}

export async function getTradingProfileVersion(params: {
  userId: string;
  accountId: string;
  versionId: string;
}): Promise<TradingProfileRecord | null> {
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId: params.userId, accountId: params.accountId },
  });
  if (!profile) return null;

  const version = await prisma.tradingProfileVersion.findFirst({
    where: { id: params.versionId, profileId: profile.id },
  });
  if (!version) return null;

  return {
    profile,
    version,
    snapshot: snapshotFromVersion(profile, version),
  };
}

export async function createDraftTradingProfileVersion(params: {
  userId: string;
  accountId: string;
  snapshot: RuntimeTradingProfileSnapshot;
  actorId?: string;
}): Promise<TradingProfileRecord> {
  const validatedSnapshot = resolveRuntimeTradingProfileSnapshot(params.snapshot);
  const name = validatedSnapshot.name.trim();
  const activeRecord = await getOrCreateActiveTradingProfile({
    userId: params.userId,
    accountId: params.accountId,
    actorId: params.actorId,
  });

  return prisma.$transaction(async (tx) => {
    const latest = await tx.tradingProfileVersion.findFirst({
      where: { profileId: activeRecord.profile.id },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const nextVersion = (latest?.version ?? 0) + 1;
    const versionId = randomUUID();

    await tx.tradingProfileVersion.updateMany({
      where: { profileId: activeRecord.profile.id, status: "DRAFT" },
      data: { status: "ARCHIVED", archivedAt: new Date() },
    });

    const profile = await tx.tradingProfile.update({
      where: { id: activeRecord.profile.id },
      data: { name },
    });

    const version = await tx.tradingProfileVersion.create({
      data: {
        id: versionId,
        profileId: profile.id,
        version: nextVersion,
        status: "DRAFT",
        schemaVersion: validatedSnapshot.schemaVersion,
        config: buildVersionConfig(validatedSnapshot, profile.id, versionId, name),
        createdBy: params.actorId ?? params.userId,
      },
    });

    return {
      profile,
      version,
      snapshot: snapshotFromVersion(profile, version),
    };
  });
}

export async function activateTradingProfileVersion(params: {
  userId: string;
  accountId: string;
  versionId: string;
}): Promise<TradingProfileRecord | null> {
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId: params.userId, accountId: params.accountId },
  });
  if (!profile) return null;

  const target = await prisma.tradingProfileVersion.findFirst({
    where: { id: params.versionId, profileId: profile.id },
  });
  if (!target) return null;

  assertTradingProfileIdentity(target.config, { profileId: profile.id, profileVersionId: target.id });
  snapshotFromVersion(profile, target);

  return prisma.$transaction(async (tx) => {
    await tx.tradingProfileVersion.updateMany({
      where: { profileId: profile.id, id: { not: target.id } },
      data: { status: "ARCHIVED", archivedAt: new Date() },
    });

    const version = await tx.tradingProfileVersion.update({
      where: { id: target.id },
      data: { status: "ACTIVE", activatedAt: new Date(), archivedAt: null },
    });

    const updatedProfile = await tx.tradingProfile.update({
      where: { id: profile.id },
      data: { activeVersionId: version.id },
    });

    return {
      profile: updatedProfile,
      version,
      snapshot: snapshotFromVersion(updatedProfile, version),
    };
  });
}
