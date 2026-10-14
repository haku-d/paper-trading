#!/usr/bin/env tsx
import { runPaeExperimentsCli } from "../lib/trading-engine/pae-experiments-cli";

runPaeExperimentsCli(process.argv.slice(2)).then(({ code, stdout, stderr }) => {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}).catch(() => {
  process.stderr.write("Experiment replay failed\n");
  process.exitCode = 2;
});
