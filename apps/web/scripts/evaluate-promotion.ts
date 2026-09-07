import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  evaluatePromotionEvidence,
  PromotionEvidenceSchema,
  renderPromotionReport,
} from "../lib/trading-engine/promotion";

function usage(): string {
  return [
    "Usage: pnpm promotion:evaluate <evidence.json> [--out <report.md>]",
    "",
    "Evaluates autonomous-paper promotion evidence locally and renders the same",
    "auditable report shape used by POST /api/v1/engine/promotions/evaluate.",
    "",
    "The command exits with code 0 only when all autonomous-paper promotion gates pass.",
    "It does not persist evidence and does not enable autonomous paper or live trading.",
  ].join("\n");
}

function parseArgs(argv: string[]): { evidencePath: string; outPath: string | null } {
  const [, , evidencePath, ...rest] = argv;
  if (!evidencePath || evidencePath === "--help" || evidencePath === "-h") {
    throw new Error(usage());
  }

  let outPath: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--out") {
      const value = rest[index + 1];
      if (!value) throw new Error("Missing value for --out\n\n" + usage());
      outPath = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}\n\n${usage()}`);
  }

  return { evidencePath, outPath };
}

async function readEvidence(path: string): Promise<unknown> {
  const raw = await readFile(resolve(path), "utf8");
  return JSON.parse(raw) as unknown;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const rawEvidence = await readEvidence(args.evidencePath);
  const parsed = PromotionEvidenceSchema.safeParse(rawEvidence);
  const result = evaluatePromotionEvidence(rawEvidence);

  if (!parsed.success) {
    console.error("Promotion evidence is malformed and failed closed.");
    console.error(JSON.stringify(parsed.error.flatten(), null, 2));
    process.exitCode = 1;
    return;
  }

  const reportMarkdown = renderPromotionReport({
    evidence: parsed.data,
    result,
    generatedAt: new Date().toISOString(),
  });

  if (args.outPath) {
    await writeFile(resolve(args.outPath), reportMarkdown, "utf8");
    console.log(`Promotion report written to ${args.outPath}`);
  } else {
    console.log(reportMarkdown);
  }

  if (result.outcome !== "APPROVED") {
    console.error(`Promotion blocked: ${result.reasonCodes.join(", ") || "unknown reason"}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
