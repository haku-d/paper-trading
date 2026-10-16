import { describe, expect, it } from "vitest";
import {
  MomentumFloatEvidenceSchema,
  MomentumNewsEvidenceSchema,
  evaluateMomentumEvidence,
} from "../momentum-provider-evidence";

const now = new Date("2026-10-15T15:00:00.000Z");
const freshNews = {
  status: "AVAILABLE",
  source: "news-vendor-a",
  asOf: "2026-10-15T14:59:00.000Z",
  catalystPresent: true,
  headlineCount: 2,
};
const freshPrimaryFloat = {
  status: "AVAILABLE",
  source: "quote-feed",
  asOf: "2026-10-15T14:00:00.000Z",
  floatShares: 10_000_000,
};
const freshSecondaryFloat = {
  status: "AVAILABLE",
  source: "float-vendor-b",
  asOf: "2026-10-15T14:00:00.000Z",
  floatShares: 11_000_000,
};

const freshness = {
  now,
  maxNewsAgeMs: 60 * 60_000,
  maxFloatAgeMs: 24 * 60 * 60_000,
};

describe("momentum provider evidence contracts", () => {
  it("validates available and explicit unavailable/error evidence states", () => {
    expect(MomentumNewsEvidenceSchema.safeParse(freshNews).success).toBe(true);
    expect(MomentumNewsEvidenceSchema.safeParse({ status: "UNAVAILABLE", reasonCode: "NOT_FOUND" }).success).toBe(true);
    expect(MomentumNewsEvidenceSchema.safeParse({ status: "ERROR", reasonCode: "PROVIDER_ERROR" }).success).toBe(true);
    expect(MomentumFloatEvidenceSchema.safeParse(freshPrimaryFloat).success).toBe(true);
    expect(MomentumFloatEvidenceSchema.safeParse({ status: "AVAILABLE", source: "x", asOf: "2026-10-15T14:00:00Z", floatShares: -1 }).success).toBe(false);
  });

  it("classifies a fresh catalyst as the main lane and fresh no-catalyst as test lane", () => {
    expect(evaluateMomentumEvidence({
      news: freshNews,
      primaryFloat: freshPrimaryFloat,
      secondaryFloat: freshSecondaryFloat,
      ...freshness,
    })).toMatchObject({ lane: "MAIN", reasonCode: null, floatShares: 10_000_000 });

    expect(evaluateMomentumEvidence({
      news: { ...freshNews, catalystPresent: false, headlineCount: 0 },
      primaryFloat: freshPrimaryFloat,
      secondaryFloat: freshSecondaryFloat,
      ...freshness,
    })).toMatchObject({ lane: "TEST", reasonCode: null });
  });

  it.each([
    [undefined, "NEWS_UNAVAILABLE"],
    [{ status: "UNAVAILABLE", reasonCode: "PROVIDER_ERROR" }, "NEWS_UNAVAILABLE"],
    [{ status: "ERROR", reasonCode: "PROVIDER_ERROR" }, "NEWS_ERROR"],
    [{ ...freshNews, asOf: "2026-10-15T13:00:00.000Z" }, "NEWS_STALE"],
    [{ ...freshNews, asOf: "2026-10-15T15:01:00.000Z" }, "NEWS_TIMESTAMP_INVALID"],
  ])("blocks unknown, unhealthy, stale, or future news evidence", (news, reasonCode) => {
    expect(evaluateMomentumEvidence({
      news,
      primaryFloat: freshPrimaryFloat,
      secondaryFloat: freshSecondaryFloat,
      ...freshness,
    })).toMatchObject({ lane: "BLOCKED", reasonCode });
  });

  it.each([
    [undefined, freshSecondaryFloat, "FLOAT_UNAVAILABLE"],
    [{ status: "UNAVAILABLE", reasonCode: "NOT_FOUND" }, freshSecondaryFloat, "FLOAT_UNAVAILABLE"],
    [{ status: "ERROR", reasonCode: "PROVIDER_ERROR" }, freshSecondaryFloat, "FLOAT_ERROR"],
    [freshPrimaryFloat, { ...freshSecondaryFloat, asOf: "2026-10-14T00:00:00.000Z" }, "FLOAT_STALE"],
    [freshPrimaryFloat, { ...freshSecondaryFloat, floatShares: 14_000_000 }, "FLOAT_SOURCES_DISAGREE"],
    [freshPrimaryFloat, { ...freshPrimaryFloat, source: "quote-feed" }, "FLOAT_SOURCES_NOT_INDEPENDENT"],
  ])("blocks invalid or conflicting float evidence", (primaryFloat, secondaryFloat, reasonCode) => {
    expect(evaluateMomentumEvidence({
      news: freshNews,
      primaryFloat,
      secondaryFloat,
      ...freshness,
    })).toMatchObject({ lane: "BLOCKED", reasonCode });
  });

  it("accepts disagreement at the inclusive 25% tolerance and blocks above it", () => {
    const accepted = evaluateMomentumEvidence({
      news: freshNews,
      primaryFloat: { ...freshPrimaryFloat, floatShares: 10_000_000 },
      secondaryFloat: { ...freshSecondaryFloat, floatShares: 12_857_142.857142858 },
      floatDisagreementTolerance: 0.25,
      ...freshness,
    });
    const rejected = evaluateMomentumEvidence({
      news: freshNews,
      primaryFloat: { ...freshPrimaryFloat, floatShares: 10_000_000 },
      secondaryFloat: { ...freshSecondaryFloat, floatShares: 12_900_000 },
      floatDisagreementTolerance: 0.25,
      ...freshness,
    });

    expect(accepted.lane).toBe("MAIN");
        expect(accepted.floatDisagreementRatio).toBeCloseTo(0.25);
        expect(accepted).toMatchObject({
          newsSource: "news-vendor-a",
          newsAsOf: "2026-10-15T14:59:00.000Z",
          primaryFloatSource: "quote-feed",
          secondaryFloatSource: "float-vendor-b",
        });
    expect(rejected).toMatchObject({ lane: "BLOCKED", reasonCode: "FLOAT_SOURCES_DISAGREE" });
  });
});
