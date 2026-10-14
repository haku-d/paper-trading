import assert from "node:assert/strict";
import type { Bar } from "../market-data/types";
import type { TradingProfileSnapshotV2 } from "./trading-profile";
import { areChartBarsValid } from "./chart-market-snapshot";
import { normalizeTsxSymbol, priorDaily, replaySession, sessionBars, validateProfile } from "./v2-replay-data-contracts";
import { getXtseSession, getZonedParts } from "./xtse-calendar";

export const DATE_COVERAGE_CLASSIFICATION = "DATE_LOCAL_COVERAGE_DIAGNOSTIC_NOT_REPLAY_AUTHORIZATION" as const;
export interface DateCoverageStream {
  symbol: string;
  role: "symbolIntraday" | "symbolDaily" | "benchmarkIntraday" | "benchmarkDaily";
  interval: "5m" | "1d";
  response: unknown;
  error: string | null;
  validationError?: string | null;
}
export interface DateCoverageInput {
  dates: string[];
  symbols: string[];
  benchmarkSymbol: "XIU.TO";
  profileV2: TradingProfileSnapshotV2;
  streams: DateCoverageStream[];
}
export interface StreamDateEvidence {
  role: DateCoverageStream["role"];
  complete: boolean;
  failures: string[];
  globalFailures: string[];
  unclassifiableIndices: number[];
  duplicateTimes: number[];
  outOfOrderTimes: number[];
  missingTimes: number[];
  invalidTimes: Array<{ time: number; fields: string[] }>;
  unexpectedTimes: number[];
  expectedSessionDates: string[];
  missingSessionDates: string[];
  duplicateSessionDates: string[];
  expectedBarCount: number;
  actualBarCount: number;
  retainedOutsideWindowCount: number;
  diagnosticValidationErrorReevaluated: boolean;
}
export interface DateCoverageRow {
  symbol: string;
  date: string;
  complete: boolean;
  failures: string[];
  intraday: StreamDateEvidence;
  daily: StreamDateEvidence;
}

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}
function timeDate(raw: unknown): { time: number; date: string } | null {
  const time = record(raw).time;
  if (typeof time !== "number" || !Number.isFinite(time) || time <= 0 || !Number.isFinite(new Date(time * 1000).getTime())) return null;
  const p = getZonedParts(new Date(time * 1000));
  return { time, date: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}` };
}
function invalidFields(raw: unknown): string[] {
  const b = record(raw);
  const fields = ["open", "high", "low", "close", "volume"].filter(key =>
    typeof b[key] !== "number" || !Number.isFinite(b[key]) || (key === "volume" ? (b[key] as number) < 0 : (b[key] as number) <= 0));
  if (!fields.length) {
    if ((b.high as number) < Math.max(b.open as number, b.close as number, b.low as number)) fields.push("high");
    if ((b.low as number) > Math.min(b.open as number, b.close as number, b.high as number)) fields.push("low");
  }
  // The real validator is authoritative, including any future structural constraints.
  if (!areChartBarsValid([raw as Bar]) && !fields.length) fields.push("OHLCV");
  return fields;
}
function previousSessions(date: string, count: number): string[] {
  const dates: string[] = [];
  for (let ms = Date.parse(`${date}T16:00:00Z`) - 86400000; dates.length < count; ms -= 86400000) {
    const session = getXtseSession(new Date(ms));
    if (session.isMarketDay) dates.unshift(session.sessionDate);
  }
  return dates;
}

/** Pure diagnostic: no filtering/repair of raw rows, universe selection, or authorization. */
export function auditV2CalibrationDateCoverage(input: DateCoverageInput) {
  const profile = validateProfile(input.profileV2);
  assert.equal(input.benchmarkSymbol, "XIU.TO", "Unexpected benchmark");
  assert.ok(input.dates.length > 0 && new Set(input.dates).size === input.dates.length, "Empty or duplicate dates");
  assert.ok(input.symbols.length > 0 && new Set(input.symbols).size === input.symbols.length, "Empty or duplicate symbols");
  for (const symbol of input.symbols) {
    assert.equal(normalizeTsxSymbol(symbol), symbol, "Symbols must be normalized");
    assert.notEqual(symbol, input.benchmarkSymbol, "Benchmark cannot be a selected symbol");
  }
  const sessions = new Map(input.dates.map(date => [date, replaySession(date, profile)]));
  const streams = new Map<string, DateCoverageStream>();
  for (const stream of input.streams) {
    const benchmark = stream.role.startsWith("benchmark");
    assert.ok(["symbolIntraday", "symbolDaily", "benchmarkIntraday", "benchmarkDaily"].includes(stream.role), "Unknown stream role");
    assert.ok(benchmark ? stream.symbol === input.benchmarkSymbol : input.symbols.includes(stream.symbol), "Unexpected stream symbol");
    assert.equal(stream.interval, stream.role.endsWith("Daily") ? "1d" : "5m", "Unexpected stream interval");
    const key = `${stream.symbol}:${stream.role}`;
    assert.ok(!streams.has(key), "Duplicate stream");
    streams.set(key, stream);
  }
  const classifiedStreams = new Map([...streams].map(([key, stream]) => {
    const bars = record(stream.response).bars;
    return [key, Array.isArray(bars) ? bars.map(timeDate) : []] as const;
  }));
  const dailyWindows = new Map<string, string[]>();
  const assess = (symbol: string, date: string, role: DateCoverageStream["role"]): StreamDateEvidence => {
    const stream = streams.get(`${symbol}:${role}`);
    const daily = role.endsWith("Daily");
    const required = role.startsWith("benchmark") ? Math.max(profile.mandate.requiredDailyBars, profile.scanners.regime.emaLongPeriod) : profile.mandate.requiredDailyBars;
    const windowKey = `${date}:${required}`;
    if (daily && !dailyWindows.has(windowKey)) dailyWindows.set(windowKey, previousSessions(date, required));
    const expectedSessionDates = daily ? dailyWindows.get(windowKey)! : [];
    const session = sessions.get(date)!;
    const open = session.openAt!.getTime() / 1000, close = session.closeAt!.getTime() / 1000;
    const grid: number[] = [];
    if (!daily) for (let time = open; time < close; time += 300) grid.push(time);
    const result: StreamDateEvidence = {
      role, complete: false, failures: [], globalFailures: [], unclassifiableIndices: [], duplicateTimes: [], outOfOrderTimes: [],
      missingTimes: [], invalidTimes: [], unexpectedTimes: [], expectedSessionDates, missingSessionDates: [], duplicateSessionDates: [],
      expectedBarCount: daily ? required : grid.length, actualBarCount: 0, retainedOutsideWindowCount: 0,
      diagnosticValidationErrorReevaluated: false,
    };
    const response = record(stream?.response), meta = record(response.meta);
    if (!stream) result.globalFailures.push("MISSING_STREAM");
    else if (stream.error !== null) result.globalFailures.push("PROVIDER_ERROR");
    if (!Array.isArray(response.bars)) result.globalFailures.push("MISSING_RAW_BARS_ARRAY");
    if (meta.symbol !== symbol || meta.currency !== "CAD" || !["TOR", "TSX", "XTSE"].includes(meta.exchange as string) || meta.interval !== (daily ? "1d" : "5m")) result.globalFailures.push("INVALID_METADATA");
    // Only archive validationError is bypassed, and only for an error-free raw array.
    // This reevaluation cannot supersede the original conservative coverage or authorize replay.
    result.diagnosticValidationErrorReevaluated = !!stream?.validationError && stream.error === null && Array.isArray(response.bars);
    const raw: unknown[] = Array.isArray(response.bars) ? response.bars : [];
    const selected: Bar[] = [], selectedDates: string[] = [];
    const seen = new Set<number>(), seenDates = new Set<string>();
    let previous: number | null = null;
    raw.forEach((row, index) => {
      const classified = classifiedStreams.get(`${symbol}:${role}`)![index];
      if (!classified) { result.unclassifiableIndices.push(index); return; }
      const { time, date: rowDate } = classified;
      // Daily identity/order/OHLCV outside the required calendar window is irrelevant.
      const within = daily ? rowDate >= expectedSessionDates[0] && rowDate <= expectedSessionDates.at(-1)! : rowDate === date;
      if (!daily || within) {
        if (seen.has(time)) result.duplicateTimes.push(time);
        if (previous !== null && time < previous) result.outOfOrderTimes.push(time);
        seen.add(time); previous = time;
      }
      if (!within) { result.retainedOutsideWindowCount++; return; }
      const fields = invalidFields(row);
      if (fields.length) result.invalidTimes.push({ time, fields });
      if (daily) {
        if (seenDates.has(rowDate)) result.duplicateSessionDates.push(rowDate);
        seenDates.add(rowDate);
        if (!expectedSessionDates.includes(rowDate)) result.unexpectedTimes.push(time);
        selected.push(row as Bar); selectedDates.push(rowDate);
      } else if (time >= open && time < close) {
        if (!grid.includes(time)) result.unexpectedTimes.push(time);
        selected.push(row as Bar);
      } else result.retainedOutsideWindowCount++;
    });
    result.actualBarCount = selected.length;
    if (result.unclassifiableIndices.length) result.globalFailures.push("UNCLASSIFIABLE_TIME");
    if (!daily && result.duplicateTimes.length) result.globalFailures.push("DUPLICATE_TIME");
    if (!daily && result.outOfOrderTimes.length) result.globalFailures.push("OUT_OF_ORDER_TIME");
    if (daily) {
      result.missingSessionDates = expectedSessionDates.filter(day => !selectedDates.includes(day));
      if (result.missingSessionDates.length) result.failures.push("DAILY_SESSION_GAP_OR_STALE_HISTORY");
      if (result.duplicateTimes.length || result.duplicateSessionDates.length) result.failures.push("DUPLICATE_DAILY_SESSION");
      if (result.outOfOrderTimes.length || selectedDates.some((day, i) => i > 0 && day <= selectedDates[i - 1])) result.failures.push("DAILY_NOT_UNIQUE_ORDERED");
    } else {
      result.missingTimes = grid.filter(time => !selected.some(bar => bar.time === time));
      if (result.missingTimes.length) result.failures.push("MISSING_5M_GRID_TIMES");
    }
    if (result.invalidTimes.length) result.failures.push("INVALID_OHLCV");
    if (result.unexpectedTimes.length) result.failures.push(daily ? "NON_SESSION_DAILY_BAR" : "UNEXPECTED_WITHIN_SESSION_TIME");
    result.failures.push(...result.globalFailures);
    if (!result.failures.length) {
      try {
        if (!areChartBarsValid(selected)) throw new Error("Invalid chart bars");
        if (daily) priorDaily(selected, date, required, role);
        else {
          sessionBars(selected, session, role);
          if ((selected.at(-1)!.time + 300) !== close) throw new Error("Missing close");
        }
      } catch { result.failures.push("REPLAY_DATA_HELPER_REJECTED"); }
    }
    result.complete = result.failures.length === 0;
    return result;
  };
  const coverage = (symbol: string, date: string, benchmark: boolean): DateCoverageRow => {
    const intraday = assess(symbol, date, benchmark ? "benchmarkIntraday" : "symbolIntraday");
    const daily = assess(symbol, date, benchmark ? "benchmarkDaily" : "symbolDaily");
    const failures = [...intraday.failures.map(f => `${intraday.role}:${f}`), ...daily.failures.map(f => `${daily.role}:${f}`)];
    return { symbol, date, complete: failures.length === 0, failures, intraday, daily };
  };
  const symbolCoverage = input.dates.flatMap(date => input.symbols.map(symbol => coverage(symbol, date, false)));
  const benchmarkCoverage = input.dates.map(date => coverage(input.benchmarkSymbol, date, true));
  const excludedDates = input.dates.flatMap(date => {
    const failedRows = [...symbolCoverage.filter(row => row.date === date), benchmarkCoverage.find(row => row.date === date)!].filter(row => !row.complete);
    return failedRows.length ? [{ date, reasons: failedRows.map(row => ({ symbol: row.symbol, failures: row.failures })) }] : [];
  });
  const eligibleDates = input.dates.filter(date => !excludedDates.some(excluded => excluded.date === date));
  return {
    classification: DATE_COVERAGE_CLASSIFICATION, sweepAllowed: false as const, replayAllowed: false as const,
    fullWindowComplete: eligibleDates.length === input.dates.length, scheduledDates: [...input.dates], selectedSymbols: [...input.symbols],
    benchmarkSymbol: input.benchmarkSymbol, eligibleDates, excludedDates, symbolCoverage, benchmarkCoverage,
    interpretation: "Diagnostic raw date-local reevaluation only; no override of original conservative coverage, no imputation, no smaller daily universe, no replay/sweep or future permission.",
  };
}
