import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { runPaeExecutionCli } from "../pae-execution-cli";

describe("read-only execution CLI", () => {
  it.each(["--help", "-h"])("prints help: %j", async flag => {
    const result = await runPaeExecutionCli([flag]);
    expect(result.code).toBe(0); expect(result.stdout).toContain("Read-only"); expect(result.stderr).toBe("");
  });
  it.each([[], ["--input="], ["--other=x"], ["--help", "--input=x"]].map(args => ({ args })))("rejects invalid arguments: %j", async ({ args }) => {
    expect((await runPaeExecutionCli(args)).code).toBe(1);
  });
  it("reads a synthetic regular file and hashes the exact bytes", async () => {
    const path = "docs/pae-execution.synthetic.example.json";
    const raw = await readFile(path, "utf8");
    const result = await runPaeExecutionCli([`--input=${path}`]);
    expect(result.code).toBe(0); const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ version: "pae-execution-report.v1", provisional: true, promotionEligible: false,
      inputSha256: createHash("sha256").update(raw).digest("hex"), result: { status: "CLOSED", executionAuthorized: false } });
  });
  it("does not expose filesystem errors", async () => {
    const result = await runPaeExecutionCli(["--input=missing-execution-test-input.json"]);
    expect(result).toMatchObject({ code: 2, stdout: "", stderr: "Unable to read a supported local UTF-8 execution JSON file\n" });
  });
  it("rejects non-JSON and invalid envelopes", async () => {
    expect((await runPaeExecutionCli(["--input=x"], async () => "bad-json")).code).toBe(2);
    const result = await runPaeExecutionCli(["--input=x"], async () => "{}");
    expect(result.code).toBe(2); expect(JSON.parse(result.stdout).result.status).toBe("INVALID_INPUT");
  });
});
