#!/usr/bin/env tsx
import { runPaeResearchCli } from "../lib/trading-engine/pae-research-cli";

runPaeResearchCli(process.argv.slice(2)).then(({ code, stdout, stderr }) => {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}).catch(() => {
  process.stderr.write("Research replay failed\n");
  process.exitCode = 2;
});
