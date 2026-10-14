import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { runPaePortfolioCli } from "../pae-portfolio-cli";
import { portfolioFixture } from "./pae-portfolio-fixtures";

describe("shared-account read-only CLI", () => {
  it.each(["--help", "-h"])("prints help: %s", async arg => {
    const result = await runPaePortfolioCli([arg]); expect(result.code).toBe(0); expect(result.stdout).toContain("Read-only"); expect(result.stderr).toBe("");
  });
  it.each([[], ["--input="], ["--input= "], ["--unknown=x"], ["--input=x", "--input=y"]].map(args => ({ args })))("rejects invalid args: %j", async ({ args }) => {
    expect((await runPaePortfolioCli(args)).code).toBe(1);
  });
  it("replays the synthetic regular file and hashes exact input bytes", async () => {
    const path = "docs/pae-portfolio.synthetic.example.json"; const text = await readFile(path, "utf8");
    const result = await runPaePortfolioCli([`--input=${path}`]); expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ inputSha256: createHash("sha256").update(text).digest("hex"),
      report: { status: "PROVISIONAL_SHARED_ACCOUNT_REPLAY", promotionEligible: false, finalTestEvaluated: false,
        account: { equity: "7018.27", cashReserved: "0" }, summary: { plannedEntries: 1, completedTrades: 1 } } });
  });
  it("does not expose local filesystem or validation internals", async () => {
    const missing = await runPaePortfolioCli(["--input=missing-portfolio-input.json"]);
    expect(missing).toMatchObject({ code: 2, stdout: "" }); expect(missing.stderr).not.toMatch(/ENOENT|stack|C:\\/);
    for (const input of ["invalid-json", "{}", JSON.stringify({ ...portfolioFixture(), stage: "FINAL" })]) {
      expect(await runPaePortfolioCli(["--input=x"], async () => input)).toMatchObject({ code: 2, stdout: "", stderr: "Invalid or unsupported PAE portfolio input\n" });
    }
  });
  it("retains the account report with error code for observed quote corruption", async () => {
    const input = portfolioFixture(["AAA"]); const quotes = [...input.markets[0].quotes.slice(0, 2), { receivedTime: input.asOf - 1, bid: "bad" }];
    const raw = { ...input, markets: [{ ...input.markets[0], quotes }] };
    const result = await runPaePortfolioCli(["--input=x"], async () => JSON.stringify(raw));
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).report.account.openAndPendingPositions).toBe(1);
  });
  it("returns a no-opportunity report without invented profits", async () => {
    const input = portfolioFixture(["AAA"]); input.history.sessions[0].bars[12].low = 98.8;
    const result = await runPaePortfolioCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(0); expect(JSON.parse(result.stdout).report.account.equity).toBe("7000");
  });
  it("flags an invalid declared release without discarding realized fills", async () => {
    const input = portfolioFixture(["AAA"]); input.settlement = { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-03-09", availableTime: 1 }] };
    const result = await runPaePortfolioCli(["--input=x"], async () => JSON.stringify(input));
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).report.summary.completedTrades).toBe(1);
  });
});
