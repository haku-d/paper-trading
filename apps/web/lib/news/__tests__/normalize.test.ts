import { describe, expect, it } from "vitest";
import { normalizeRawNewsItem } from "@/lib/news/normalize";
import type { RawNewsItem } from "@/lib/news/providers/types";

function makeRawNewsItem(overrides: Partial<RawNewsItem> = {}): RawNewsItem {
  return {
    providerKey: "yahoo",
    url: "https://finance.yahoo.com/news/nvidia-ai-chip-demand.html?utm_source=test&gclid=abc#section",
    title: " Nvidia rises on AI chip demand ",
    summary: "  Demand for AI accelerators remains strong.  ",
    bodySnippet: "\u0000Data center revenue increased.\n",
    author: " Reporter Name ",
    sourceName: " Yahoo Finance ",
    imageUrl: " https://example.com/image.jpg ",
    publishedAt: "2026-09-24T12:34:56.000Z",
    symbols: [" nvda ", "NVDA", " amd "],
    raw: { id: "raw-1" },
    ...overrides,
  };
}

describe("normalizeRawNewsItem", () => {
  it("normalizes a valid raw news item", () => {
    const article = normalizeRawNewsItem(makeRawNewsItem());

    expect(article).not.toBeNull();
    expect(article).toMatchObject({
      providerKey: "yahoo",
      title: "Nvidia rises on AI chip demand",
      summary: "Demand for AI accelerators remains strong.",
      bodySnippet: "Data center revenue increased.",
      author: "Reporter Name",
      sourceName: "Yahoo Finance",
      imageUrl: "https://example.com/image.jpg",
      language: "en",
      symbols: ["NVDA", "AMD"],
      raw: { id: "raw-1" },
    });
    expect(article?.publishedAt?.toISOString()).toBe("2026-09-24T12:34:56.000Z");
    expect(article?.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("strips URL fragments and common tracking params", () => {
    const article = normalizeRawNewsItem(makeRawNewsItem());

    expect(article?.url).toBe("https://finance.yahoo.com/news/nvidia-ai-chip-demand.html");
  });

  it("normalizes canonical URLs when supplied", () => {
    const article = normalizeRawNewsItem(makeRawNewsItem({
      canonicalUrl: "https://finance.yahoo.com/news/nvidia-ai-chip-demand.html?utm_medium=email",
    }));

    expect(article?.canonicalUrl).toBe("https://finance.yahoo.com/news/nvidia-ai-chip-demand.html");
  });

  it("returns null when title is missing", () => {
    expect(normalizeRawNewsItem(makeRawNewsItem({ title: "   " }))).toBeNull();
  });

  it("returns null when URL is invalid", () => {
    expect(normalizeRawNewsItem(makeRawNewsItem({ url: "not a url" }))).toBeNull();
  });

  it("drops invalid publishedAt values", () => {
    const article = normalizeRawNewsItem(makeRawNewsItem({ publishedAt: "not a date" }));

    expect(article).not.toBeNull();
    expect(article?.publishedAt).toBeUndefined();
  });

  it("accepts Date instances for publishedAt", () => {
    const publishedAt = new Date("2026-09-24T15:00:00.000Z");
    const article = normalizeRawNewsItem(makeRawNewsItem({ publishedAt }));

    expect(article?.publishedAt).toEqual(publishedAt);
  });
});
