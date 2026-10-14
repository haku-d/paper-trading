import { createHash } from "node:crypto";
import { PAE_SPEC_VERSION, type PaeDetectorMode, type PaeDetectorResult } from "./pae-contracts";
import { detectPaeSignals } from "./pae-signals";
import type { PaeSignalResult, PaeVariantSignalResult } from "./pae-signal-contracts";
import { adaptPaeHistory } from "./pae-history";

export type PaeReplayMode = "BOTH" | PaeDetectorMode;
export interface PaeReplayConfiguration {
  mode: PaeReplayMode;
  asOf?: number;
}
export interface PaeReplayCliArgs extends PaeReplayConfiguration {
  input: string;
}
export type ParsedPaeReplayCliArgs =
  | { kind: "help" }
  | { kind: "error"; message: string }
  | { kind: "args"; args: PaeReplayCliArgs };

type PaeHistoryDataset = ReturnType<typeof adaptPaeHistory>;
export interface PaeReplayFunnel {
  sessions: number;
  pressureEvents: number;
  basesQualified: number;
  candidateWindows: number;
  /** Candidate rejection reasons plus detector cancellations; full data audits are retained separately. */
  rejections: number;
  cancelled: number;
  pending: number;
}
export interface PaeReplaySignalCounts {
  /** Signal selection is not evidence of an executable or fillable entry. */
  selected: number;
  invalidated: number;
  cancelled: number;
  pending: number;
  noSignal: number;
  baseUnavailable: number;
}
export interface PaeReplayReport {
  status: "PROVISIONAL_DETECTOR_REPLAY";
  promotionEligible: false;
  manualAuditCompleted: false;
  schemaVersion: PaeHistoryDataset["schemaVersion"];
  datasetSha256: string;
  specVersion: typeof PAE_SPEC_VERSION;
  source: PaeHistoryDataset["source"];
  warnings: string[];
  configuration: PaeReplayConfiguration;
  sessions: Array<{
    session: PaeHistoryDataset["sessions"][number]["session"];
    asOf: number;
    audit: PaeHistoryDataset["sessions"][number]["audit"];
    results: Partial<Record<PaeDetectorMode, PaeDetectorResult>>;
    signals: Partial<Record<PaeDetectorMode, Pick<PaeSignalResult, "range" | "breakout">>>;
  }>;
  aggregates: Partial<Record<PaeDetectorMode, PaeReplayFunnel>>;
  signalAggregates: Partial<Record<PaeDetectorMode, { range: PaeReplaySignalCounts; breakout: PaeReplaySignalCounts }>>;
  delayedOnlyQualified?: number;
}

function parseAsOf(value: string): number | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return undefined;
  const [, date, time, seconds = "00", fraction = "", zone] = match;
  const local = `${date}T${time}:${seconds}`;
  const localMilliseconds = Date.parse(`${local}${fraction}Z`);
  if (!Number.isFinite(localMilliseconds) || new Date(localMilliseconds).toISOString().slice(0, 19) !== local) return undefined;
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return undefined;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds / 1000 : undefined;
}

export function parsePaeReplayCliArgs(argv: readonly string[]): ParsedPaeReplayCliArgs {
  const seen = new Set<string>();
  let input: string | undefined;
  let mode: PaeReplayMode = "BOTH";
  let asOf: number | undefined;
  let help = false;
  for (const arg of argv) {
    const equals = arg.indexOf("=");
    const key = arg === "-h" ? "--help" : equals < 0 ? arg : arg.slice(0, equals);
    if (!["--input", "--mode", "--as-of", "--json", "--help"].includes(key)) {
      return { kind: "error", message: arg.startsWith("-") ? "Unknown PAE replay flag" : "Positional arguments are not accepted" };
    }
    if (seen.has(key)) return { kind: "error", message: `Duplicate flag: ${key}` };
    seen.add(key);
    if (key === "--help" || key === "--json") {
      if (equals >= 0) return { kind: "error", message: `${key} does not take a value` };
      if (key === "--help") help = true;
      continue;
    }
    if (equals < 0) return { kind: "error", message: `${key} requires =<value>` };
    const value = arg.slice(equals + 1);
    if (key === "--input") {
      if (!value.trim()) return { kind: "error", message: "--input requires a nonempty file path" };
      input = value;
    } else if (key === "--mode") {
      if (value !== "BOTH" && value !== "IMMEDIATE" && value !== "DELAYED") {
        return { kind: "error", message: "--mode must be BOTH, IMMEDIATE, or DELAYED" };
      }
      mode = value;
    } else {
      asOf = parseAsOf(value);
      if (asOf === undefined) return { kind: "error", message: "--as-of must be a valid ISO8601 datetime with explicit Z or offset" };
    }
  }
  if (help) return { kind: "help" };
  if (input === undefined) return { kind: "error", message: "--input=<file> is required" };
  return { kind: "args", args: { input, mode, ...(asOf === undefined ? {} : { asOf }) } };
}

function emptySignalCounts(): PaeReplaySignalCounts {
  return { selected: 0, invalidated: 0, cancelled: 0, pending: 0, noSignal: 0, baseUnavailable: 0 };
}
const signalStatusCount: Record<PaeVariantSignalResult["status"], keyof PaeReplaySignalCounts> = {
  SIGNAL_SELECTED: "selected",
  INVALIDATED: "invalidated",
  CANCELLED: "cancelled",
  WAITING_FOR_SIGNAL: "pending",
  NO_SIGNAL: "noSignal",
  BASE_UNAVAILABLE: "baseUnavailable",
};

export function buildPaeReplayReport(inputText: string, args: PaeReplayConfiguration): PaeReplayReport {
  if (args.mode !== "BOTH" && args.mode !== "IMMEDIATE" && args.mode !== "DELAYED") {
    throw new Error("Invalid PAE replay mode");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(inputText);
  } catch {
    throw new Error("Invalid PAE history JSON");
  }
  const dataset = adaptPaeHistory(raw, args.asOf);
  const modes: PaeDetectorMode[] = args.mode === "BOTH" ? ["IMMEDIATE", "DELAYED"] : [args.mode];
  const aggregates: PaeReplayReport["aggregates"] = {};
  const signalAggregates: PaeReplayReport["signalAggregates"] = {};
  for (const mode of modes) {
    aggregates[mode] = { sessions: 0, pressureEvents: 0, basesQualified: 0, candidateWindows: 0, rejections: 0, cancelled: 0, pending: 0 };
    signalAggregates[mode] = { range: emptySignalCounts(), breakout: emptySignalCounts() };
  }
  const sessions = dataset.sessions.map(({ session, bars, asOf, audit, priorSessionDates }) => {
    const results: Partial<Record<PaeDetectorMode, PaeDetectorResult>> = {};
    const signals: PaeReplayReport["sessions"][number]["signals"] = {};
    for (const mode of modes) {
      // References retain every raw row; the helper applies availability at each signal decision.
      const { baseDetection: result, range, breakout } = detectPaeSignals({
        session, bars, asOf, mode, history: dataset.sessions,
        ...(priorSessionDates === undefined ? {} : { priorSessionDates }),
      });
      results[mode] = result;
      signals[mode] = { range, breakout };
      signalAggregates[mode]!.range[signalStatusCount[range.status]] += 1;
      signalAggregates[mode]!.breakout[signalStatusCount[breakout.status]] += 1;
      const funnel = aggregates[mode]!;
      funnel.sessions += 1;
      funnel.pressureEvents += Number(result.pressure !== null);
      funnel.basesQualified += Number(result.base !== null);
      funnel.candidateWindows += result.candidates.length;
      funnel.rejections += result.candidates.reduce((count, candidate) => count + candidate.rejections.length, 0) + Number(result.cancellation !== null);
      funnel.cancelled += Number(result.status === "CANCELLED");
      funnel.pending += Number(result.status === "WAITING_FOR_PRESSURE" || result.status === "SEARCHING_BASE");
    }
    // Keep the adapter's whole-input audit even when the detector stopped on an earlier bar.
    return { session, asOf, audit, results, signals };
  });
  return {
    status: "PROVISIONAL_DETECTOR_REPLAY",
    promotionEligible: false,
    manualAuditCompleted: false,
    schemaVersion: dataset.schemaVersion,
    datasetSha256: createHash("sha256").update(inputText, "utf8").digest("hex"),
    specVersion: PAE_SPEC_VERSION,
    source: dataset.source,
    warnings: dataset.warnings,
    configuration: { mode: args.mode, ...(args.asOf === undefined ? {} : { asOf: args.asOf }) },
    sessions,
    aggregates,
    signalAggregates,
    ...(args.mode === "BOTH" ? {
      delayedOnlyQualified: sessions.filter(({ results }) => results.DELAYED?.base !== null && results.IMMEDIATE?.base === null).length,
    } : {}),
  };
}

export const PAE_REPLAY_USAGE = `Usage: pnpm exec tsx scripts/replay-pae-history.ts --input=<file> [options]

File-backed, read-only PAE detector replay. No trades, P&L, or live-readiness verdict.
Input: strict pae-history.v1 JSON, at most 32 MiB. Output: one JSON document.

Options:
  --input=<file>       Required local history file
  --mode=<mode>        BOTH (default), IMMEDIATE, or DELAYED
  --as-of=<ISO8601>    Optional cutoff with explicit Z or UTC offset
  --json              Accepted; JSON is also the default output
  --help, -h          Show this help

All reports remain PROVISIONAL_DETECTOR_REPLAY and ineligible for promotion.
Exit codes: 0 success/help, 1 invalid arguments, 2 read/schema/runtime failure.`;
