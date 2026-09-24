import type { NewsProviderKey, NewsTopicKey } from "@/lib/news/config";
import type { NewsInstrumentMatch } from "./instruments";

const PROVIDER_WEIGHTS: Record<NewsProviderKey, number> = {
  reuters: 0.3,
  "trading-economics": 0.25,
  yahoo: 0.2,
  gurufocus: 0.2,
};

function recencyBoost(now: Date, publishedAt: Date | undefined): number {
  if (!publishedAt) return 0.05;
  const ageMs = Math.max(0, now.getTime() - publishedAt.getTime());
  const ageHours = ageMs / 3_600_000;
  if (ageHours <= 2) return 0.2;
  if (ageHours <= 12) return 0.15;
  if (ageHours <= 24) return 0.1;
  if (ageHours <= 72) return 0.05;
  return 0;
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

export function scoreNewsRelevance(input: {
  providerKey: NewsProviderKey;
  sectors: NewsTopicKey[];
  instruments: NewsInstrumentMatch[];
  publishedAt?: Date;
  now?: Date;
}): number {
  const providerWeight = PROVIDER_WEIGHTS[input.providerKey];
  const sectorBoost = Math.min(0.2, input.sectors.length * 0.08);
  const instrumentBoost = Math.max(0, ...input.instruments.map((instrument) => instrument.confidence)) * 0.3;

  return clampScore(
    providerWeight +
      sectorBoost +
      instrumentBoost +
      recencyBoost(input.now ?? new Date(), input.publishedAt),
  );
}
