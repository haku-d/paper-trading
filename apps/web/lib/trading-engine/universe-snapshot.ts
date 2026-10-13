import { z } from "zod";
import { prisma } from "@/lib/db";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";
import { ENGINE_EXCLUSION_REASON_CODES } from "./pipeline-contracts";
import { RuntimeTradingProfileSnapshotSchema, resolveRuntimeTradingProfileSnapshot, type RuntimeTradingProfileSnapshot } from "./trading-profile";

const positiveNumber = z.number().finite().positive();
const nonNegativeNumber = z.number().finite().nonnegative();
const optionalPositiveNumber = positiveNumber.optional();

export const UniverseCandidateInputSchema = z.object({
  instrumentId: z.string().min(1).optional(),
  symbol: z.string().min(1),
  venue: z.string().min(1),
  currency: z.string().min(1),
  securityType: z.string().min(1),
  isEtf: z.boolean(),
  tradingState: z.enum(["ACTIVE", "HALTED", "SUSPENDED", "DELISTED", "UNKNOWN"]),
  previousCloseCad: optionalPositiveNumber,
  adv20Shares: nonNegativeNumber,
  medianDollarVolumeCad: nonNegativeNumber,
  completedDailyBars: z.number().int().nonnegative(),
  dataCompletenessPct: z.number().finite().min(0).max(100),
  measuredAt: z.string().datetime(),
}).strict();

export type UniverseCandidateInput = z.infer<typeof UniverseCandidateInputSchema>;

export const UniverseEvaluationInputSchema = z.object({
  userId: z.string().min(1),
  accountId: z.string().min(1),
  sessionId: z.string().min(1),
  venue: z.literal("XTSE"),
  snapshotAt: z.string().datetime(),
  dataVersion: z.string().min(1),
  profile: RuntimeTradingProfileSnapshotSchema,
  candidates: z.array(UniverseCandidateInputSchema),
}).strict();

export type UniverseEvaluationInput = Omit<z.infer<typeof UniverseEvaluationInputSchema>, "profile"> & {
  profile: RuntimeTradingProfileSnapshot;
};

export type UniverseMembershipDecision = {
  instrumentId?: string;
  symbol: string;
  included: boolean;
  reasonCodes: string[];
  measuredValues: {
    venue: string;
    currency: string;
    securityType: string;
    isEtf: boolean;
    tradingState: string;
    previousCloseCad: number | null;
    adv20Shares: number;
    medianDollarVolumeCad: number;
    completedDailyBars: number;
    dataCompletenessPct: number;
    measuredAt: string;
  };
  thresholdValues: UniverseThresholdValues;
};

export type UniverseThresholdValues = {
  allowedVenue: "XTSE";
  requiredCurrency: "CAD";
  requiredSecurityType: "COMMON_SHARE";
  etfsAllowed: false;
  minPriceCad: number;
  maxPriceCad: number;
  minAdv20Shares: number;
  minMedianDollarVolumeCad: number;
  requiredDailyBars: number;
  minDataCompletenessPct: number;
};

export type PointInTimeUniverseSnapshot = {
  userId: string;
  accountId: string;
  sessionId: string;
  profileVersionId: string;
  venue: "XTSE";
  snapshotAt: string;
  dataVersion: string;
  thresholdValues: UniverseThresholdValues;
  reasonSummary: Record<string, number>;
  memberships: UniverseMembershipDecision[];
};

export const EntryRecheckInputSchema = z.object({
  symbol: z.string().min(1),
  quote: z.object({
    bid: positiveNumber.nullable().optional(),
    ask: positiveNumber.nullable().optional(),
    last: positiveNumber,
    tradingState: z.enum(["ACTIVE", "HALTED", "SUSPENDED", "DELISTED", "UNKNOWN"]),
    providerTs: z.string().datetime(),
    receivedAt: z.string().datetime(),
    qualityStatus: z.enum(["VALID", "QUARANTINED"]),
  }).strict(),
  profile: RuntimeTradingProfileSnapshotSchema,
  asOf: z.string().datetime(),
}).strict();

export type EntryRecheckDecision = {
  passed: boolean;
  reasonCodes: string[];
  measuredValues: {
    symbol: string;
    lastCad: number;
    spreadBps: number | null;
    quoteAgeMs: number;
    tradingState: string;
    qualityStatus: string;
  };
  thresholdValues: {
    minPriceCad: number;
    maxPriceCad: number;
    maxCurrentSpreadBps: number;
    maxQuoteAgeMs: number;
    requiredTradingState: "ACTIVE";
  };
};

type UniversePrisma = typeof prisma & {
  universeSnapshot: {
    upsert(args: unknown): Promise<{ id: string }>;
  };
  universeMembership: {
    upsert(args: unknown): Promise<unknown>;
  };
  $transaction<T>(callback: (tx: UniversePrisma) => Promise<T>): Promise<T>;
};

function db(): UniversePrisma {
  return prisma as UniversePrisma;
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

function thresholdsFromProfile(profile: RuntimeTradingProfileSnapshot): UniverseThresholdValues {
  return {
    allowedVenue: "XTSE",
    requiredCurrency: "CAD",
    requiredSecurityType: "COMMON_SHARE",
    etfsAllowed: false,
    minPriceCad: profile.mandate.minPriceCad,
    maxPriceCad: profile.mandate.maxPriceCad,
    minAdv20Shares: profile.mandate.minAdv20Shares,
    minMedianDollarVolumeCad: profile.mandate.minMedianDollarVolumeCad,
    requiredDailyBars: profile.mandate.requiredDailyBars,
    minDataCompletenessPct: 95,
  };
}

function incrementReason(summary: Record<string, number>, code: string): void {
  summary[code] = (summary[code] ?? 0) + 1;
}

function evaluateCandidate(candidate: UniverseCandidateInput, thresholds: UniverseThresholdValues): UniverseMembershipDecision {
  const reasonCodes: string[] = [];
  const symbol = normalizeSymbol(candidate.symbol);
  const previousCloseCad = candidate.previousCloseCad ?? null;
  const securityType = candidate.securityType.trim().toUpperCase();

  if (candidate.venue !== thresholds.allowedVenue) reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.venueNotAllowed);
  if (candidate.currency !== thresholds.requiredCurrency) reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.currencyNotCad);
  if (securityType !== thresholds.requiredSecurityType) reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.instrumentNotCommonShare);
  if (candidate.isEtf) reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.etfExcluded);
  if (previousCloseCad === null || previousCloseCad < thresholds.minPriceCad || previousCloseCad > thresholds.maxPriceCad) {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.priceOutsideMandate);
  }
  if (candidate.adv20Shares < thresholds.minAdv20Shares) reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.liquidityBelowAdv);
  if (candidate.medianDollarVolumeCad < thresholds.minMedianDollarVolumeCad) {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.liquidityBelowDollarVolume);
  }
  if (candidate.completedDailyBars < thresholds.requiredDailyBars || candidate.dataCompletenessPct < thresholds.minDataCompletenessPct) {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.historyInsufficient);
  }
  if (candidate.tradingState !== "ACTIVE") reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.tradingStateNotActive);

  return {
    instrumentId: candidate.instrumentId,
    symbol,
    included: reasonCodes.length === 0,
    reasonCodes,
    measuredValues: {
      venue: candidate.venue,
      currency: candidate.currency,
      securityType,
      isEtf: candidate.isEtf,
      tradingState: candidate.tradingState,
      previousCloseCad,
      adv20Shares: candidate.adv20Shares,
      medianDollarVolumeCad: candidate.medianDollarVolumeCad,
      completedDailyBars: candidate.completedDailyBars,
      dataCompletenessPct: candidate.dataCompletenessPct,
      measuredAt: candidate.measuredAt,
    },
    thresholdValues: thresholds,
  };
}

export function buildPointInTimeUniverseSnapshot(input: UniverseEvaluationInput): PointInTimeUniverseSnapshot {
  const profile = resolveRuntimeTradingProfileSnapshot(input.profile);
  const parsed = UniverseEvaluationInputSchema.parse({ ...input, profile });
  const thresholds = thresholdsFromProfile(profile);
  const memberships = [...parsed.candidates]
    .sort((left, right) => normalizeSymbol(left.symbol).localeCompare(normalizeSymbol(right.symbol)))
    .map((candidate) => evaluateCandidate(candidate, thresholds));
  const reasonSummary: Record<string, number> = {};

  for (const membership of memberships) {
    for (const reason of membership.reasonCodes) incrementReason(reasonSummary, reason);
  }

  return {
    userId: parsed.userId,
    accountId: parsed.accountId,
    sessionId: parsed.sessionId,
    profileVersionId: profile.profileVersionId,
    venue: parsed.venue,
    snapshotAt: parsed.snapshotAt,
    dataVersion: parsed.dataVersion,
    thresholdValues: thresholds,
    reasonSummary,
    memberships,
  };
}

export async function buildUniverseSnapshotForActiveProfile(input: Omit<UniverseEvaluationInput, "profile">): Promise<PointInTimeUniverseSnapshot> {
  const profileRecord = await getOrCreateActiveTradingProfile({ userId: input.userId, accountId: input.accountId });
  return buildPointInTimeUniverseSnapshot({ ...input, profile: profileRecord.snapshot });
}

export async function persistPointInTimeUniverseSnapshot(snapshot: PointInTimeUniverseSnapshot): Promise<{ id: string }> {
  return db().$transaction(async (tx) => {
    const txDb = tx as UniversePrisma;
    const persistedSnapshot = await txDb.universeSnapshot.upsert({
      where: {
        accountId_sessionId_profileVersionId: {
          accountId: snapshot.accountId,
          sessionId: snapshot.sessionId,
          profileVersionId: snapshot.profileVersionId,
        },
      },
      create: {
        userId: snapshot.userId,
        accountId: snapshot.accountId,
        sessionId: snapshot.sessionId,
        profileVersionId: snapshot.profileVersionId,
        venue: snapshot.venue,
        snapshotAt: new Date(snapshot.snapshotAt),
        dataVersion: snapshot.dataVersion,
        thresholdValues: snapshot.thresholdValues,
        reasonSummary: snapshot.reasonSummary,
      },
      update: {
        venue: snapshot.venue,
        snapshotAt: new Date(snapshot.snapshotAt),
        dataVersion: snapshot.dataVersion,
        thresholdValues: snapshot.thresholdValues,
        reasonSummary: snapshot.reasonSummary,
      },
    });

    for (const membership of snapshot.memberships) {
      await txDb.universeMembership.upsert({
        where: {
          snapshotId_symbol: {
            snapshotId: persistedSnapshot.id,
            symbol: membership.symbol,
          },
        },
        create: {
          snapshotId: persistedSnapshot.id,
          instrumentId: membership.instrumentId ?? null,
          symbol: membership.symbol,
          included: membership.included,
          reasonCodes: membership.reasonCodes,
          measuredValues: membership.measuredValues,
          thresholdValues: membership.thresholdValues,
          evaluatedAt: new Date(snapshot.snapshotAt),
        },
        update: {
          instrumentId: membership.instrumentId ?? null,
          included: membership.included,
          reasonCodes: membership.reasonCodes,
          measuredValues: membership.measuredValues,
          thresholdValues: membership.thresholdValues,
          evaluatedAt: new Date(snapshot.snapshotAt),
        },
      });
    }

    return persistedSnapshot;
  });
}

function spreadBps(bid: number | null | undefined, ask: number | null | undefined): number | null {
  if (bid == null || ask == null || bid <= 0 || ask <= 0 || ask < bid) return null;
  const midpoint = (bid + ask) / 2;
  return midpoint > 0 ? ((ask - bid) / midpoint) * 10_000 : null;
}

export function revalidateUniverseMembershipForEntry(input: z.infer<typeof EntryRecheckInputSchema>): EntryRecheckDecision {
  const parsed = EntryRecheckInputSchema.parse(input);
  const profile = resolveRuntimeTradingProfileSnapshot(parsed.profile);
  const reasonCodes: string[] = [];
  const quoteAge = Date.parse(parsed.asOf) - Date.parse(parsed.quote.providerTs);
  const measuredSpreadBps = spreadBps(parsed.quote.bid, parsed.quote.ask);

  if (parsed.quote.qualityStatus !== "VALID" || quoteAge > profile.dataQuality.maxQuoteAgeMs) {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.dataStaleOrInvalid);
  }
  if (parsed.quote.last < profile.mandate.minPriceCad || parsed.quote.last > profile.mandate.maxPriceCad) {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.priceOutsideMandate);
  }
  if (measuredSpreadBps === null || measuredSpreadBps > profile.quality.maxCurrentSpreadBps) {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.dataStaleOrInvalid);
  }
  if (parsed.quote.tradingState !== "ACTIVE") {
    reasonCodes.push(ENGINE_EXCLUSION_REASON_CODES.tradingStateNotActive);
  }

  return {
    passed: reasonCodes.length === 0,
    reasonCodes: [...new Set(reasonCodes)],
    measuredValues: {
      symbol: normalizeSymbol(parsed.symbol),
      lastCad: parsed.quote.last,
      spreadBps: measuredSpreadBps,
      quoteAgeMs: quoteAge,
      tradingState: parsed.quote.tradingState,
      qualityStatus: parsed.quote.qualityStatus,
    },
    thresholdValues: {
      minPriceCad: profile.mandate.minPriceCad,
      maxPriceCad: profile.mandate.maxPriceCad,
      maxCurrentSpreadBps: profile.quality.maxCurrentSpreadBps,
      maxQuoteAgeMs: profile.dataQuality.maxQuoteAgeMs,
      requiredTradingState: "ACTIVE",
    },
  };
}
