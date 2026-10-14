import { createHash } from "node:crypto";
import { readLocalPaeHistoryFile } from "./pae-history-file";
import { replayPaeResearch } from "./pae-research";

const usage = "Usage: pnpm exec tsx scripts/replay-pae-research.ts --input=<research.json>\nRead-only independent event study; DEVELOPMENT/VALIDATION only. No shared portfolio or final-test/live approval.";
export async function runPaeResearchCli(args: string[], readInput = readLocalPaeHistoryFile): Promise<{ code: number; stdout: string; stderr: string }> {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { code: 0, stdout: `${usage}\n`, stderr: "" };
  if (args.length !== 1 || !args[0].startsWith("--input=") || !args[0].slice(8).trim()) return { code: 1, stdout: "", stderr: `${usage}\n` };
  let text: string;
  try { text = await readInput(args[0].slice(8)); }
  catch { return { code: 2, stdout: "", stderr: "Unable to read a supported local UTF-8 research JSON file\n" }; }
  try {
    const report = replayPaeResearch(JSON.parse(text));
    const dataError = report.sessions.some(session => session.stage === "ADMISSION_DATA_ERROR" ||
      session.execution?.status === "DATA_ERROR" || session.execution?.status === "INVALID_INPUT");
    const output = { inputSha256: createHash("sha256").update(text).digest("hex"), report };
    return { code: dataError ? 2 : 0, stdout: `${JSON.stringify(output, null, 2)}\n`, stderr: "" };
  } catch { return { code: 2, stdout: "", stderr: "Invalid or unsupported PAE research input\n" }; }
}
