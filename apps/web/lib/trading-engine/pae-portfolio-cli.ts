import { createHash } from "node:crypto";
import { readLocalPaeHistoryFile } from "./pae-history-file";
import { replayPaePortfolio } from "./pae-portfolio";

const usage = "Usage: pnpm exec tsx scripts/replay-pae-portfolio.ts --input=<portfolio.json>\nRead-only shared-account replay; explicit settlement and fees required. DEVELOPMENT/VALIDATION only; no live approval.";
export async function runPaePortfolioCli(args: string[], readInput = readLocalPaeHistoryFile): Promise<{ code: number; stdout: string; stderr: string }> {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { code: 0, stdout: `${usage}\n`, stderr: "" };
  if (args.length !== 1 || !args[0].startsWith("--input=") || !args[0].slice(8).trim()) return { code: 1, stdout: "", stderr: `${usage}\n` };
  let text: string;
  try { text = await readInput(args[0].slice(8)); }
  catch { return { code: 2, stdout: "", stderr: "Unable to read a supported local UTF-8 portfolio JSON file\n" }; }
  try {
    const report = replayPaePortfolio(JSON.parse(text));
    const dataError = report.actions.some(action => action.type === "DATA_ERROR") ||
      report.account.breaches.some(reason => reason.startsWith("INVALID_SETTLEMENT_RELEASE:")) ||
      report.sessions.some(row => row.stage === "ADMISSION_DATA_ERROR" || row.execution?.status === "DATA_ERROR" || row.execution?.status === "INVALID_INPUT");
    return { code: dataError ? 2 : 0, stdout: `${JSON.stringify({ inputSha256: createHash("sha256").update(text).digest("hex"), report }, null, 2)}\n`, stderr: "" };
  } catch { return { code: 2, stdout: "", stderr: "Invalid or unsupported PAE portfolio input\n" }; }
}
