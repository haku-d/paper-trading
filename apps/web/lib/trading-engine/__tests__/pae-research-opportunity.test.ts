import { describe, expect, it } from "vitest";
import { buildPaeResearchReplay, replayPaeResearch } from "../pae-research";
import { PaeResearchInputSchema } from "../pae-research-config";
import { replayPaeResearchOpportunity } from "../pae-research-opportunity";
import { researchFixture } from "./pae-research-fixtures";

describe("shared independent opportunity preparation", () => {
  it("retains the exact admission snapshot without changing the public baseline report", () => {
    const input = PaeResearchInputSchema.parse(researchFixture());
    const built = buildPaeResearchReplay(input);
    expect(built.report).toEqual(replayPaeResearch(input));
    const entry = built.preparedEntries.get(JSON.stringify(["TEST", "2026-03-09"]));
    expect(entry?.asOf).toBe(built.report.sessions[0].entry?.plan?.decisionTime);
    expect(entry?.quotes).toHaveLength(1); expect(entry?.config.fees).toEqual(input.config.fees);
  });
  it("does not expose fake prepared intents when quote coverage is missing", () => {
    const input = PaeResearchInputSchema.parse({ ...researchFixture(), markets: [] });
    const built = buildPaeResearchReplay(input);
    expect(built.preparedEntries.size).toBe(0);
    expect(built.report.sessions[0].stage).toBe("MARKET_DATA_MISSING");
  });
  it("keeps no-signal rows untouched and never invents an entry", () => {
    const raw = researchFixture(); raw.history.sessions[0].bars[12].low = 98.8;
    const input = PaeResearchInputSchema.parse(raw); const row = replayPaeResearch(input).sessions[0];
    const result = replayPaeResearchOpportunity(input, row, input.markets[0]);
    expect(result.sessionResult).toEqual(row); expect(result.entryInput).toBeNull();
  });
});
