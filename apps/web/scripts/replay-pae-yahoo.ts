#!/usr/bin/env tsx
import { runPaeYahooCli } from "../lib/trading-engine/pae-yahoo-cli";

runPaeYahooCli(process.argv.slice(2)).then(({ code, stdout, stderr }) => {
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = code;
}).catch(() => {
  process.stderr.write("Replay failed: unexpected runtime failure\n");
  process.exitCode = 2;
});
