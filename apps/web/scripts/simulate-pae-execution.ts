#!/usr/bin/env tsx
import { runPaeExecutionCli } from "../lib/trading-engine/pae-execution-cli";

runPaeExecutionCli(process.argv.slice(2)).then(({ code, stdout, stderr }) => {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}).catch(() => {
  process.stderr.write("Execution simulation failed\n");
  process.exitCode = 2;
});
