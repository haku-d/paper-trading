import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { runPaeExperimentsCli } from "../pae-experiments-cli";
import { experimentFixture } from "./pae-experiment-fixtures";
import { RESEARCH_SIGNAL } from "./pae-research-fixtures";

describe("read-only experiment CLI", () => {
  it.each(["--help", "-h"])("prints help: %s", async arg => {
    const result = await runPaeExperimentsCli([arg]); expect(result.code).toBe(0); expect(result.stdout).toContain("Read-only"); expect(result.stderr).toBe("");
  });
  it.each([[], ["--input="], ["--input= "], ["--unknown=x"], ["--input=x", "--input=y"]].map(args => ({ args })))("rejects invalid args: %j", async ({ args }) => {
    expect((await runPaeExperimentsCli(args)).code).toBe(1);
  });
  it("emits one provisional report with the exact input-byte hash", async () => {
    const path = "docs/pae-experiments.synthetic.example.json"; const text = await readFile(path, "utf8");
    const result = await runPaeExperimentsCli([`--input=${path}`]); expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ inputSha256: createHash("sha256").update(text).digest("hex"),
      report: { promotionEligible: false, finalTestEvaluated: false, controlsCompleted: false,
        baseline: { summary: { completedNetPnl: "18.27" } }, stresses: expect.arrayContaining([expect.objectContaining({ scenario: "ENTRY_TWO_TICKS", status: "NO_EXECUTION" })]) } });
  });
  it("rejects file, JSON, envelope and FINAL errors without leaking internals", async () => {
    const missing = await runPaeExperimentsCli(["--input=missing-experiment-input.json"]);
    expect(missing).toMatchObject({ code: 2, stdout: "" }); expect(missing.stderr).not.toMatch(/ENOENT|stack|C:\\/);
    const final = experimentFixture(); final.baseline.stage = "FINAL";
    for (const text of ["bad-json", "{}", JSON.stringify(final)]) expect(await runPaeExperimentsCli(["--input=x"], async () => text)).toMatchObject({ code: 2, stdout: "" });
  });
  it("keeps reports and exposure when observable execution quotes are corrupt", async () => {
    const input = experimentFixture(); input.baseline.asOf = RESEARCH_SIGNAL + 5;
    const raw = { ...input, baseline: { ...input.baseline, markets: [{ ...input.baseline.markets[0], quotes: [...input.baseline.markets[0].quotes.slice(0, 2),
      { receivedTime: RESEARCH_SIGNAL + 4, bid: "bad", symbol: "TEST" }] }] } };
    const result = await runPaeExperimentsCli(["--input=x"], async () => JSON.stringify(raw));
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).report.baseline.summary.unresolvedTrades).toBe(1);
  });
  it("retains admission-data error reports", async () => {
    const input = experimentFixture(); input.baseline.markets[0].quotes = [{ ...input.baseline.markets[0].quotes[0], bid: "bad" }];
    const result = await runPaeExperimentsCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).report.baseline.sessions[0].stage).toBe("ADMISSION_DATA_ERROR");
  });
  it("returns a nonzero status but retains reports for observed candle-data corruption", async () => {
    const input = experimentFixture(); input.baseline.history.sessions[0].bars[0].low = 0;
    const result = await runPaeExperimentsCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).report.cohorts[0].cohort).toBe("DATA_UNAVAILABLE");
  });
  it("also flags audited opening-price defects while retaining the outcome report", async () => {
    const input = experimentFixture(); input.baseline.history.sessions[0].bars[0].open = 99.5;
    const result = await runPaeExperimentsCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).report.baseline.summary.dataLimitedSessions).toBe(1);
  });
  it("returns no-trade reports without fabricated profit or execution evidence", async () => {
    const input = experimentFixture(); input.baseline.markets = [];
    const result = await runPaeExperimentsCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(0); expect(JSON.parse(result.stdout).report.stresses.every((row: { status: string }) => row.status === "NO_EXECUTION")).toBe(true);
  });
});
