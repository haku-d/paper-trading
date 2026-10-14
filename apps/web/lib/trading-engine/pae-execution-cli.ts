import { createHash } from "node:crypto";
import { readLocalPaeHistoryFile } from "./pae-history-file";
import { simulatePaeExecution } from "./pae-execution";

const usage = "Usage: pnpm exec tsx scripts/simulate-pae-execution.ts --input=<execution.json>\nRead-only provisional top-of-book simulation; no broker orders or live authorization.";
export async function runPaeExecutionCli(args: string[], readInput = readLocalPaeHistoryFile): Promise<{ code: number; stdout: string; stderr: string }> {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { code: 0, stdout: `${usage}\n`, stderr: "" };
  if (args.length !== 1 || !args[0].startsWith("--input=") || !args[0].slice(8).trim()) return { code: 1, stdout: "", stderr: `${usage}\n` };
  let text: string, raw: unknown;
  try { text = await readInput(args[0].slice(8)); raw = JSON.parse(text); }
  catch { return { code: 2, stdout: "", stderr: "Unable to read a supported local UTF-8 execution JSON file\n" }; }
  const result = simulatePaeExecution(raw);
  const report = { version: "pae-execution-report.v1", provisional: true, promotionEligible: false,
    inputSha256: createHash("sha256").update(text).digest("hex"), result };
  return { code: ["INVALID_INPUT", "DATA_ERROR"].includes(result.status) ? 2 : 0, stdout: `${JSON.stringify(report, null, 2)}\n`, stderr: "" };
}
