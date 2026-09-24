import { describe, expect, it } from "vitest";
import { classifyNewsSectors } from "@/lib/news/classify/sectors";

function classify(title: string, summary?: string) {
  return classifyNewsSectors({ title, summary, bodySnippet: undefined, sourceName: undefined });
}

describe("classifyNewsSectors", () => {
  it("classifies oil headlines", () => {
    const result = classify("Oil prices rise after OPEC production cuts");

    expect(result.sectors).toContain("oil");
    expect(result.scores.oil).toBeGreaterThanOrEqual(2);
  });

  it("classifies gold headlines", () => {
    const result = classify("Gold climbs as investors seek safe haven");

    expect(result.sectors).toContain("gold");
    expect(result.scores.gold).toBeGreaterThanOrEqual(2);
  });

  it("classifies AI headlines", () => {
    const result = classify("Microsoft expands generative AI copilot features");

    expect(result.sectors).toContain("ai");
    expect(result.scores.ai).toBeGreaterThanOrEqual(2);
  });

  it("classifies semiconductor headlines", () => {
    const result = classify("Micron gains as memory chip demand improves");

    expect(result.sectors).toContain("semiconductor");
    expect(result.scores.semiconductor).toBeGreaterThanOrEqual(2);
  });

  it("classifies combined AI and semiconductor headlines", () => {
    const result = classify("Nvidia unveils new AI chip for data centers");

    expect(result.sectors).toEqual(expect.arrayContaining(["ai", "semiconductor"]));
  });

  it("uses summary text when title alone is not enough", () => {
    const result = classify("Stocks move higher", "Chip makers rallied as semiconductor demand improved");

    expect(result.sectors).toContain("semiconductor");
  });

  it("returns no sectors for unrelated headlines", () => {
    const result = classify("Local restaurant opens new downtown location");

    expect(result.sectors).toEqual([]);
    expect(result.scores).toMatchObject({ oil: 0, gold: 0, ai: 0, semiconductor: 0 });
  });
});
