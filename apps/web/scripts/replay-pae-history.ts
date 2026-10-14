#!/usr/bin/env tsx
import { PaeHistoryFileError, readLocalPaeHistoryFile } from "../lib/trading-engine/pae-history-file";
import {
  buildPaeReplayReport,
  PAE_REPLAY_USAGE,
  parsePaeReplayCliArgs,
} from "../lib/trading-engine/pae-replay-cli";

async function main(): Promise<number> {
  const parsed = parsePaeReplayCliArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    process.stdout.write(`${PAE_REPLAY_USAGE}\n`);
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(`Error: ${parsed.message}\n`);
    return 1;
  }
  let text: string;
  try {
    text = await readLocalPaeHistoryFile(parsed.args.input);
  } catch (error) {
    const message = error instanceof PaeHistoryFileError ? error.message : "Unable to read local input file";
    process.stderr.write(`Replay failed: ${message}\n`);
    return 2;
  }
  try {
    const report = buildPaeReplayReport(text, parsed.args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  } catch {
    // Adapter errors may contain untrusted source metadata or row values.
    process.stderr.write("Replay failed: invalid history JSON/schema or detector runtime failure\n");
    return 2;
  }
}

main().then((code) => {
  process.exitCode = code;
}).catch(() => {
  process.stderr.write("Replay failed: unexpected runtime failure\n");
  process.exitCode = 2;
});
