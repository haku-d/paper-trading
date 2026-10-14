#!/usr/bin/env tsx
import { runPaePortfolioCli } from "../lib/trading-engine/pae-portfolio-cli";

runPaePortfolioCli(process.argv.slice(2)).then(({ code, stdout, stderr }) => {
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}).catch(() => {
  process.stderr.write("Portfolio replay failed\n");
  process.exitCode = 2;
});
