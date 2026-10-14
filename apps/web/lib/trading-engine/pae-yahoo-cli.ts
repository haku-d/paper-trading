import { validatePaeYahooRequest, type PaeYahooReport, type PaeYahooRequest, type PaeYahooSnapshot } from "./pae-yahoo-contracts";
import { fetchPaeYahooSnapshots } from "./pae-yahoo-fetch";

export interface PaeYahooCliDependencies {
  /** Milliseconds since Unix epoch; sampled exactly once for a valid invocation. */
  clock?: () => number;
  fetchSnapshots?: (request: PaeYahooRequest) => Promise<PaeYahooSnapshot[]>;
  buildReplay?: (request: PaeYahooRequest, snapshots: readonly PaeYahooSnapshot[]) => PaeYahooReport;
}
export interface PaeYahooCliResult { code: 0 | 1 | 2; stdout: string; stderr: string }
export type ParsedPaeYahooCliArgs =
  | { kind: "help" }
  | { kind: "error" }
  | { kind: "args"; args: Omit<PaeYahooRequest, "asOf"> };

export const PAE_YAHOO_USAGE = `Usage (from apps/web):
  pnpm exec tsx scripts/replay-pae-yahoo.ts --symbols=BB.TO,CNR.TO [options]

Read-only, provisional Yahoo candle replay. No trades, database access or file writes.
Output: one JSON report including exact response snapshots, history and replay.
Operators may redirect stdout; this CLI has no output-file/overwrite API.
Unofficial Yahoo chart endpoint: no API, schema, or availability guarantee.
Terms notice is informational, not legal advice or permission for redistribution;
review Yahoo's applicable terms before use or redistribution.

Options:
  --symbols=<list>                      Required unique uppercase .TO symbols (1..20)
  --days=<integer>                      1..60 (default 30)
  --mode=<mode>                         BOTH (default), IMMEDIATE, or DELAYED
  --reconstruction-delay-seconds=<n>     0..3600 (default 1; unmeasured assumption)
  --help, -h                            Help only; no network

Fixed HTTPS Yahoo chart hosts, sequential requests, at most two attempts per symbol.
15 seconds per attempt, 2 MiB per response, 32 MiB total response bytes.
All reports remain provisional and ineligible for promotion or execution.
Exit codes: 0 help/provisional (missing data alone may be 0), 1 flags,
2 fetch/schema/runtime failure or audited nonmissing corruption/row malformation.`;

export function parsePaeYahooCliArgs(args: readonly string[]): ParsedPaeYahooCliArgs {
  const values = new Map<string, string>();
  let help = false;
  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      if (help) return { kind: "error" };
      help = true;
      continue;
    }
    const match = /^--(symbols|days|mode|reconstruction-delay-seconds)=(.+)$/.exec(arg);
    if (!match || values.has(match[1])) return { kind: "error" };
    values.set(match[1], match[2]);
  }
  if (help) return { kind: "help" };
  const numeric = (key: string, fallback: number) => {
    const value = values.get(key);
    return value === undefined ? fallback : /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  };
  const request = {
    symbols: values.get("symbols")?.split(",") ?? [],
    days: numeric("days", 30), mode: values.get("mode") ?? "BOTH",
    reconstructionDelaySeconds: numeric("reconstruction-delay-seconds", 1), asOf: Math.floor(Date.now() / 1000),
  } as PaeYahooRequest;
  try { validatePaeYahooRequest(request); } catch { return { kind: "error" }; }
  const { asOf: _asOf, ...configuration } = request;
  return { kind: "args", args: configuration };
}

/** Missing observations alone are not evidence of corrupt observed data. */
export function hasPaeYahooDataCorruption(report: PaeYahooReport): boolean {
  if (report.replay?.sessions.some(({ audit }) => audit.issues.some((issue: { code: string }) => issue.code !== "MISSING_BAR"))) return true;
  const missingOrOutsideScope = new Set([
    "MISSING_SNAPSHOT", "MISSING_OPENING_BAR", "NO_CANDLES", "INCOMPLETE_SESSION",
    "ROW_OUTSIDE_REQUEST_RANGE", "SESSION_OUTSIDE_REQUEST_RANGE", "NONREGULAR_SESSION",
    "NONREGULAR_OR_AFTER_CLOSE_ROW", "INCOMPLETE_BAR",
  ]);
  return report.exclusions.some(({ reason }) => !missingOrOutsideScope.has(reason));
}

export async function runPaeYahooCli(args: readonly string[], dependencies: PaeYahooCliDependencies = {}): Promise<PaeYahooCliResult> {
  const parsed = parsePaeYahooCliArgs(args);
  if (parsed.kind === "help") return { code: 0, stdout: `${PAE_YAHOO_USAGE}\n`, stderr: "" };
  if (parsed.kind === "error") return { code: 1, stdout: "", stderr: "Error: invalid Yahoo replay flags; use --help\n" };
  const warning = "Warning: reconstruction delay is an unmeasured assumption, not historical receipt evidence\n";
  try {
    const request: PaeYahooRequest = { ...parsed.args, asOf: Math.floor((dependencies.clock ?? Date.now)() / 1000) };
    validatePaeYahooRequest(request);
    const snapshots = await (dependencies.fetchSnapshots ?? fetchPaeYahooSnapshots)(request);
    const buildReplay = dependencies.buildReplay ?? (await import("./pae-yahoo")).buildPaeYahooReplay;
    const report = buildReplay(request, snapshots);
    const corrupt = hasPaeYahooDataCorruption(report);
    const missing = !report.replay || report.replay.sessions.length === 0;
    return {
      code: corrupt ? 2 : 0,
      stdout: `${JSON.stringify(report, null, 2)}\n`,
      stderr: warning + (missing ? "Warning: no usable sessions; missing observations are not a successful data audit\n" : "") +
        (corrupt ? "Replay failed: audited data corruption or row malformation; JSON report retained\n" : ""),
    };
  } catch {
    return { code: 2, stdout: "", stderr: warning + "Replay failed: Yahoo fetch/schema/runtime failure\n" };
  }
}
