import { describe, expect, it } from "vitest";
import {
  createNewsArticleHash,
  headlineTokens,
  jaccardSimilarity,
  normalizeHeadline,
  normalizeNewsUrl,
} from "@/lib/news/dedupe";

describe("normalizeNewsUrl", () => {
  it("removes fragments and common tracking params", () => {
    expect(normalizeNewsUrl("https://example.com/news/story?utm_source=x&gclid=y&id=123#comments"))
      .toBe("https://example.com/news/story?id=123");
  });

  it("normalizes equivalent tracked URLs to the same value", () => {
    const left = normalizeNewsUrl("https://example.com/news/story?utm_campaign=a&utm_medium=email&id=123");
    const right = normalizeNewsUrl("https://example.com/news/story?id=123&utm_source=newsletter");

    expect(left).toBe(right);
  });
});

describe("normalizeHeadline", () => {
  it("normalizes punctuation, casing, and whitespace", () => {
    expect(normalizeHeadline("  Nvidia’s “AI” Chip Demand!!!  "))
      .toBe("nvidia s ai chip demand");
  });
});

describe("createNewsArticleHash", () => {
  const base = {
    url: "https://example.com/news/story?utm_source=x",
    title: "Oil prices rise after OPEC cuts",
    sourceName: "Example News",
    publishedAt: new Date("2026-09-24T12:00:00.000Z"),
  };

  it("returns a stable SHA-256 hash", () => {
    const hash = createNewsArticleHash(base);

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(createNewsArticleHash(base)).toBe(hash);
  });

  it("uses canonical URL when supplied", () => {
    const canonicalHash = createNewsArticleHash({
      ...base,
      url: "https://syndicated.example.com/story-copy",
      canonicalUrl: "https://example.com/news/story?utm_medium=email",
    });
    const directHash = createNewsArticleHash({
      ...base,
      url: "https://example.com/news/story",
    });

    expect(canonicalHash).toBe(directHash);
  });

  it("treats URLs differing only by tracking params as duplicates", () => {
    const left = createNewsArticleHash({
      ...base,
      url: "https://example.com/news/story?utm_source=x&utm_campaign=y",
    });
    const right = createNewsArticleHash({
      ...base,
      url: "https://example.com/news/story?gclid=abc",
    });

    expect(left).toBe(right);
  });

  it("uses title, source, and date bucket in the hash", () => {
    const original = createNewsArticleHash(base);
    const differentTitle = createNewsArticleHash({ ...base, title: "Gold rises as inflation cools" });
    const differentSource = createNewsArticleHash({ ...base, sourceName: "Other News" });
    const differentDate = createNewsArticleHash({ ...base, publishedAt: new Date("2026-09-25T00:00:00.000Z") });

    expect(differentTitle).not.toBe(original);
    expect(differentSource).not.toBe(original);
    expect(differentDate).not.toBe(original);
  });
});

describe("headlineTokens and jaccardSimilarity", () => {
  it("drops common stop words from headline tokens", () => {
    expect(Array.from(headlineTokens("Oil prices rise after the OPEC cut")))
      .toEqual(["oil", "prices", "rise", "after", "opec", "cut"]);
  });

  it("scores similar headlines higher than unrelated headlines", () => {
    const original = headlineTokens("Nvidia shares rise as AI chip demand accelerates");
    const similar = headlineTokens("Nvidia rises as demand for AI chips accelerates");
    const unrelated = headlineTokens("Gold climbs as investors seek safe haven");

    expect(jaccardSimilarity(original, similar)).toBeGreaterThan(0.4);
    expect(jaccardSimilarity(original, unrelated)).toBeLessThan(0.2);
  });
});
