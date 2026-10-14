import { createHash } from "node:crypto";
import { readLocalPaeHistoryFile } from "./pae-history-file";
import { replayPaeExperiments } from "./pae-experiments";
import type { PaeResearchSessionResult } from "./pae-research-contracts";

const usage = "Usage: pnpm exec tsx scripts/replay-pae-experiments.ts --input=<experiments.json>\nRead-only timing, support and ordinary-breakout controls and frozen-intent execution stresses. DEVELOPMENT/VALIDATION only; no final-test or live approval.";
const dataError = (row: Omit<PaeResearchSessionResult, "baseDetection"> & { baseDetection?: PaeResearchSessionResult["baseDetection"] }) => row.stage === "ADMISSION_DATA_ERROR" ||
  row.baseDetection?.status === "CANCELLED" || row.signal.status === "CANCELLED" ||
  row.audit.issues.some(issue => issue.code !== "MISSING_BAR") ||
  row.execution?.status === "DATA_ERROR" || row.execution?.status === "INVALID_INPUT";
export async function runPaeExperimentsCli(args: string[], readInput = readLocalPaeHistoryFile): Promise<{ code: number; stdout: string; stderr: string }> {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { code: 0, stdout: `${usage}\n`, stderr: "" };
  if (args.length !== 1 || !args[0].startsWith("--input=") || !args[0].slice(8).trim()) return { code: 1, stdout: "", stderr: `${usage}\n` };
  let text: string;
  try { text = await readInput(args[0].slice(8)); }
  catch { return { code: 2, stdout: "", stderr: "Unable to read a supported local UTF-8 experiments JSON file\n" }; }
  try {
    const report = replayPaeExperiments(JSON.parse(text));
    const error = report.baseline.sessions.some(dataError) || report.randomOffset.sessions.some(row => dataError(row.replay)) || report.stresses.some(stress => stress.sessions.some(dataError)) || report.controls.some(control => control.sessions.some(dataError));
    return { code: error ? 2 : 0, stdout: `${JSON.stringify({ inputSha256: createHash("sha256").update(text).digest("hex"), report }, null, 2)}\n`, stderr: "" };
  } catch { return { code: 2, stdout: "", stderr: "Invalid or unsupported PAE experiments input\n" }; }
}
