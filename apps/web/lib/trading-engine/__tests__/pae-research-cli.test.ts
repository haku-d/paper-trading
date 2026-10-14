import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { runPaeResearchCli } from "../pae-research-cli";
import { RESEARCH_SIGNAL, researchFixture, researchQuote } from "./pae-research-fixtures";

describe("file-backed research CLI", () => {
  it.each(["--help", "-h"])("prints safe read-only help: %s", async arg => {
    const result = await runPaeResearchCli([arg]); expect(result.code).toBe(0);
    expect(result.stdout).toContain("Read-only"); expect(result.stderr).toBe("");
  });
  it.each([[], ["--input="], ["--input=  "], ["--unknown=x"], ["file.json"], ["--input=x", "--input=y"]].map(args => ({ args })))("rejects invalid args: %j", async ({ args }) => {
    const result = await runPaeResearchCli(args); expect(result.code).toBe(1); expect(result.stderr).toContain("Usage:");
  });
  it("hashes exact input bytes and produces one provisional JSON document", async () => {
    const path = "docs/pae-research.synthetic.example.json"; const text = await readFile(path, "utf8");
    const result = await runPaeResearchCli([`--input=${path}`]); expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ inputSha256: createHash("sha256").update(text).digest("hex"),
      report: { finalTestEvaluated: false, promotionEligible: false, summary: { completedTrades: 1, completedNetPnl: "18.27" } } });
  });
  it("rejects malformed JSON, schema, and unsupported files without internal errors", async () => {
    expect((await runPaeResearchCli(["--input=x"], async () => "bad-json"))).toMatchObject({ code: 2, stdout: "" });
    expect((await runPaeResearchCli(["--input=x"], async () => "{}"))).toMatchObject({ code: 2, stdout: "" });
    const result = await runPaeResearchCli(["--input=missing-research-file.json"]);
    expect(result).toMatchObject({ code: 2, stdout: "" }); expect(result.stderr).not.toMatch(/ENOENT|stack|C:\\/);
  });
  it("returns error status but retains the report for observed quote corruption", async () => {
    const input = researchFixture(); input.markets[0].quotes = [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2)];
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes, { receivedTime: RESEARCH_SIGNAL + 4, bid: "bad", symbol: "TEST" }] }] };
    const result = await runPaeResearchCli(["--input=x"], async () => JSON.stringify(raw));
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).report.summary.unresolvedTrades).toBe(1);
  });
  it("returns a valid no-trade report without inventing expectancy", async () => {
    const input = researchFixture(); input.markets[0].quotes = [];
    const result = await runPaeResearchCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(0); expect(JSON.parse(result.stdout).report.summary.netExpectancyCad).toBeNull();
  });
});
