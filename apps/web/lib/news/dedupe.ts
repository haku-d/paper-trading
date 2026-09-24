import { createHash } from "node:crypto";

const TRACKING_PARAMS = new Set([
  "cmpid",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ocid",
  "ref",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term",
]);

export function normalizeNewsUrl(value: string): string {
  const url = new URL(value);

  for (const key of Array.from(url.searchParams.keys())) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }

  url.hash = "";
  return url.toString();
}

export function normalizeHeadline(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9$.:\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function publishedDateBucket(publishedAt: Date | undefined): string {
  if (!publishedAt) return "undated";
  return publishedAt.toISOString().slice(0, 10);
}

export function createNewsArticleHash(input: {
  canonicalUrl?: string;
  url: string;
  title: string;
  sourceName?: string;
  publishedAt?: Date;
}): string {
  const urlKey = normalizeNewsUrl(input.canonicalUrl || input.url);
  const parts = [
    urlKey,
    normalizeHeadline(input.title),
    input.sourceName?.trim().toLowerCase() || "unknown-source",
    publishedDateBucket(input.publishedAt),
  ];

  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

export function headlineTokens(value: string): Set<string> {
  const stopWords = new Set(["a", "an", "and", "as", "for", "in", "of", "on", "the", "to", "with"]);
  return new Set(normalizeHeadline(value).split(" ").filter((token) => token && !stopWords.has(token)));
}

export function jaccardSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) return 1;

  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }

  const union = new Set([...left, ...right]).size;
  return union === 0 ? 0 : intersection / union;
}
