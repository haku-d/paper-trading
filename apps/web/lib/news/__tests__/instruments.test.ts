import { describe, expect, it } from "vitest";
import { mapNewsInstruments } from "@/lib/news/classify/instruments";
import type { NewsTopicKey } from "@/lib/news/config";
import type { NormalizedNewsArticle } from "@/lib/news/normalize";

function mapArticle(input: {
  title: string;
  summary?: string;
  symbols?: string[];
  sectors?: NewsTopicKey[];
}) {
  const article: Pick<NormalizedNewsArticle, "title" | "summary" | "bodySnippet" | "symbols"> = {
    title: input.title,
    summary: input.summary,
    bodySnippet: undefined,
    symbols: input.symbols ?? [],
  };

  return mapNewsInstruments({ article, sectors: input.sectors ?? [] });
}

function symbols(matches: ReturnType<typeof mapArticle>): string[] {
  return matches.map((match) => match.symbol);
}

describe("mapNewsInstruments", () => {
  it("maps provider-supplied symbols with highest confidence", () => {
    const matches = mapArticle({
      title: "Chip stocks rally",
      symbols: ["NVDA"],
      sectors: ["semiconductor"],
    });

    expect(matches[0]).toMatchObject({
      symbol: "NVDA",
      confidence: 0.98,
      matchReason: "provider_symbol",
    });
  });

  it("maps explicit ticker mentions", () => {
    const matches = mapArticle({ title: "$NVDA rises after AI chip announcement", sectors: ["ai", "semiconductor"] });

    expect(matches).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "NVDA", confidence: 0.95, matchReason: "ticker_exact" }),
    ]));
  });

  it("maps Nvidia company and alias mentions", () => {
    const matches = mapArticle({ title: "Nvidia shares rise as AI demand accelerates", sectors: ["ai", "semiconductor"] });

    expect(symbols(matches)).toContain("NVDA");
  });

  it("maps Micron to MU", () => {
    const matches = mapArticle({ title: "Micron gains as memory chip demand improves", sectors: ["semiconductor"] });

    expect(symbols(matches)).toContain("MU");
  });

  it("maps Google to GOOGL", () => {
    const matches = mapArticle({ title: "Google expands Gemini AI tools for enterprises", sectors: ["ai"] });

    expect(symbols(matches)).toContain("GOOGL");
  });

  it("maps Apple to AAPL when sector context is relevant", () => {
    const matches = mapArticle({ title: "Apple announces new AI features", sectors: ["ai"] });

    expect(symbols(matches)).toContain("AAPL");
  });

  it("does not map ambiguous Apple mentions without market or technology context", () => {
    const matches = mapArticle({ title: "Apple harvest improves after favorable weather", sectors: [] });

    expect(symbols(matches)).not.toContain("AAPL");
  });

  it("adds default oil ETF mapping for broad oil articles", () => {
    const matches = mapArticle({ title: "Oil prices jump after OPEC production cuts", sectors: ["oil"] });

    expect(matches).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "USO", confidence: 0.45, matchReason: "sector_default" }),
    ]));
  });

  it("adds default gold ETF mapping for broad gold articles", () => {
    const matches = mapArticle({ title: "Gold climbs as investors seek safe haven", sectors: ["gold"] });

    expect(matches).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: "GLD", confidence: 0.45, matchReason: "sector_default" }),
    ]));
  });

  it("keeps the highest-confidence match for duplicate symbol evidence", () => {
    const matches = mapArticle({
      title: "$NVDA and Nvidia rally on AI demand",
      sectors: ["ai", "semiconductor"],
    });

    expect(matches.find((match) => match.symbol === "NVDA")).toMatchObject({
      confidence: 0.95,
      matchReason: "ticker_exact",
    });
  });
});
