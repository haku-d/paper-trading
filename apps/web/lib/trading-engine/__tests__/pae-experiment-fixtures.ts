import { researchFixture, researchQuote, RESEARCH_OPEN } from "./pae-research-fixtures";

export function experimentFixture() {
  const baseline = researchFixture();
  baseline.markets[0].quotes = Array.from({ length: 6 }, (_, index) => {
    const end = RESEARCH_OPEN + (13 + index) * 300;
    return [researchQuote(end + 1.1), researchQuote(end + 2), researchQuote(end + 3, "99", "99.01")];
  }).flat();
  return { version: "pae-experiments.v1", baseline,
    registration: { id: "SYNTHETIC-predeclared-control-and-stress", registeredAt: Date.parse("2026-02-01T00:00:00Z") / 1000,
      randomOffsetSeed: "SYNTHETIC-fixed-seed-v1" } };
}
