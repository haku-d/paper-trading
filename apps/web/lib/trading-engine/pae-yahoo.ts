import { createHash } from "node:crypto";
import { z } from "zod";
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS } from "./pae-contracts";
import { buildPaeReplayReport } from "./pae-replay-cli";
import { validatePaeYahooRequest, type PaeYahooReport, type PaeYahooRequest, type PaeYahooSnapshot } from "./pae-yahoo-contracts";
import { getXtseSession } from "./xtse-calendar";

const epoch = z.number().finite().int().positive().refine((n) => Number.isSafeInteger(n) && Number.isFinite(new Date(n * 1000).getTime()));

const snapshotSchema = z.object({
  symbol: z.string(), endpoint: z.string(), fetchedAt: epoch,
  responseSha256: z.string().regex(/^[a-f0-9]{64}$/), responseText: z.string(),
});
const period = z.object({ start: epoch, end: epoch }).refine((p) => p.end > p.start);
const nestedPeriods = z.array(z.array(period));
const tradingPeriods = z.union([nestedPeriods, z.object({ regular: nestedPeriods })]);
const metaSchema = z.object({
  symbol: z.string(), currency: z.literal("CAD"), exchangeName: z.literal("TOR"),
  instrumentType: z.literal("EQUITY"), exchangeTimezoneName: z.literal("America/Toronto"),
  dataGranularity: z.literal("5m"), tradingPeriods: tradingPeriods.optional(),
});
const field = z.array(z.number().finite().nullable());
const resultSchema = z.object({
  meta: z.unknown(), timestamp: z.array(epoch),
  indicators: z.object({ quote: z.array(z.object({ open: field, high: field, low: field, close: field, volume: field })).length(1) }),
}).refine((r) => Object.values(r.indicators.quote[0]).every((values) => values.length === r.timestamp.length));
const chartSchema = z.object({ chart: z.object({ error: z.null(), result: z.array(resultSchema).length(1) }) });
type Row = { time: number; open: number; high: number; low: number; close: number; volume: number };
type Session = { symbol: string; sessionDate: string; openTime: number; closeTime: number; openingPrice: number };
type Entry = { session: Session; bars: Row[]; priorSessionDates: string[] };

function modeledDate(date: string) {
  // 17:00 UTC remains the same Toronto civil date on either side of DST.
  return getXtseSession(new Date(`${date}T17:00:00Z`));
}
function previousDates(date: string): string[] {
  const cursor = new Date(`${date}T17:00:00Z`);
  const dates: string[] = [];
  while (dates.length < 20) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const key = cursor.toISOString().slice(0, 10);
    if (modeledDate(key).isMarketDay) dates.unshift(key);
  }
  return dates;
}
function validEndpoint(endpoint: string, symbol: string, request: PaeYahooRequest): boolean {
  try {
    const url = new URL(endpoint);
    const expected: Record<string, string> = {
      includePrePost: "false", interval: "5m",
      period1: String(request.asOf - request.days * 86400), period2: String(request.asOf),
    };
    return url.protocol === "https:" && ["query1.finance.yahoo.com", "query2.finance.yahoo.com"].includes(url.hostname) &&
      !url.port && !url.username && !url.password && !url.hash &&
      url.pathname === `/v8/finance/chart/${encodeURIComponent(symbol)}` &&
      endpoint.slice(0, endpoint.indexOf("?")) === `${url.origin}/v8/finance/chart/${encodeURIComponent(symbol)}` &&
      [...url.searchParams.keys()].length === 4 &&
      Object.entries(expected).every(([key, value]) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value);
  } catch {
    return false;
  }
}

/** Pure candle adaptation: no network, execution, quote inference or historical receipt claims. */
export function buildPaeYahooReplay(request: PaeYahooRequest, snapshots: readonly PaeYahooSnapshot[]): PaeYahooReport {
  validatePaeYahooRequest(request);
  const now = Date.now() / 1000;
  const report: PaeYahooReport = {
    version: "pae-yahoo-report.v1", status: "PROVISIONAL_YAHOO_CANDLE_REPLAY",
    researchOnly: true, executionAuthorized: false, promotionEligible: false, manualAuditCompleted: false,
    request: { ...request, symbols: [...request.symbols] }, snapshots: snapshots.map((s) => ({ ...s })),
    warnings: [
      "UNOFFICIAL_YAHOO_CHART_API: no official schema or availability guarantee",
      "MODEL_NOT_AUDITED: XTSE calendar is modeled, not independently audited",
      "YAHOO_PROVISIONAL_CORRECTIONS: recent candles may contain later corrections",
      "NOT_POINT_IN_TIME: snapshot fetch times and hashes are reproducibility evidence only, not causal historical availability",
      "POINT_IN_TIME_UNIVERSE_MISSING: requested symbols are not a historical universe",
      "NO_QUOTES: candles provide no bid/ask or spread evidence",
      "NO_EXECUTION: signals are not executable orders or fills",
      "UNMEASURED_RECEIPTS: explicit reconstruction delay is an assumption, not measured latency",
      "OPENING_AUCTION_UNKNOWN: intraday auction contamination and first continuous trade are not proven",
      "FIRST_OPEN_PROXY: openingPrice is the first complete valid 09:30 candle open, not a continuous-trading proof",
      "INTRADAY_COMPLETENESS_NOT_GUARANTEED: no filling, sorting, deduplication or adjustment",
    ], exclusions: [], history: null, replay: null,
  };
  const exclude = (symbol: string, reason: string, sessionDate: string | null = null, rowIndex: number | null = null, timestamp: number | null = null) => {
    report.exclusions.push({ symbol, sessionDate, rowIndex, timestamp, reason });
  };
  const rangeStart = request.asOf - request.days * 86400;
  const sessions: Entry[] = [];
  const expected = new Map<string, { openTime: number; closeTime: number }>();
  const cursor = new Date(rangeStart * 1000);
  cursor.setUTCHours(17, 0, 0, 0);
  // Include a boundary civil date even when its regular session is only partly requested.
  cursor.setUTCDate(cursor.getUTCDate() - 1);
  for (; cursor.getTime() / 1000 <= request.asOf + 86400; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const model = getXtseSession(cursor);
    if (!model.openAt || !model.closeAt) continue;
    const openTime = model.openAt.getTime() / 1000;
    const closeTime = model.closeAt.getTime() / 1000;
    if (closeTime <= rangeStart || openTime > request.asOf) continue;
    expected.set(model.sessionDate, { openTime, closeTime });
  }
  for (const snap of snapshots) {
    if (!request.symbols.includes(snap.symbol)) exclude(snap.symbol, "UNREQUESTED_SNAPSHOT_SYMBOL");
  }
  for (const symbol of request.symbols) {
    const candidates = snapshots.filter((s) => s.symbol === symbol);
    const rowsByDate = new Map<string, Row[]>();
    const firstOpenings = new Map<string, { row: Row | null; rowIndex: number }>();
    const conflicts = new Set<string>();
    const parseSnapshot = () => {
      if (candidates.length !== 1) {
        exclude(symbol, candidates.length === 0 ? "MISSING_SNAPSHOT" : "DUPLICATE_SNAPSHOT");
        return;
      }
      const snapshot = candidates[0];
      if (!epoch.safeParse(snapshot.fetchedAt).success || snapshot.fetchedAt < request.asOf || snapshot.fetchedAt > now + 300) {
        exclude(symbol, "SNAPSHOT_TIME_INVALID");
        return;
      }
      if (!snapshotSchema.safeParse(snapshot).success) { exclude(symbol, "SNAPSHOT_SCHEMA_INVALID"); return; }
      if (createHash("sha256").update(snapshot.responseText, "utf8").digest("hex") !== snapshot.responseSha256) {
        exclude(symbol, "RESPONSE_HASH_MISMATCH"); return;
      }
      if (!validEndpoint(snapshot.endpoint, symbol, request)) { exclude(symbol, "ENDPOINT_MISMATCH"); return; }
      let raw: unknown;
      try { raw = JSON.parse(snapshot.responseText); }
      catch { exclude(symbol, "RESPONSE_JSON_INVALID"); return; }
      const parsed = chartSchema.safeParse(raw);
      if (!parsed.success) { exclude(symbol, "YAHOO_CHART_SCHEMA_INVALID_OR_ERROR"); return; }
      const result = parsed.data.chart.result[0];
      const meta = metaSchema.safeParse(result.meta);
      if (!meta.success || meta.data.symbol !== symbol) { exclude(symbol, "YAHOO_META_INVALID"); return; }
      const declared = meta.data.tradingPeriods;
      if (declared === undefined) report.warnings.push(`${symbol}: TRADING_PERIODS_UNAVAILABLE`);
      else {
        const regular = Array.isArray(declared) ? declared : declared.regular;
        for (const p of regular.flat()) {
          const model = getXtseSession(new Date(p.start * 1000));
          if (p.start !== (model.openAt?.getTime() ?? 0) / 1000 || p.end !== (model.closeAt?.getTime() ?? 0) / 1000) {
            // Mark every modeled session intersecting a conflicting period, not just its start date.
            conflicts.add(model.sessionDate);
            for (const [date, bounds] of expected) {
              if (p.start < bounds.closeTime && p.end > bounds.openTime) conflicts.add(date);
            }
            exclude(symbol, "TRADING_PERIOD_CONFLICT", model.sessionDate, null, p.start);
          }
        }
      }
      if (result.timestamp.length === 0) exclude(symbol, "NO_CANDLES");
      const quote = result.indicators.quote[0];
      for (const [rowIndex, timestamp] of result.timestamp.entries()) {
        const model = getXtseSession(new Date(timestamp * 1000));
        const date = model.sessionDate;
        const bounds = expected.get(date);
        if (timestamp < rangeStart) { exclude(symbol, "ROW_OUTSIDE_REQUEST_RANGE", date, rowIndex, timestamp); continue; }
        if (!model.openAt || !model.closeAt) { exclude(symbol, "NONREGULAR_SESSION", date, rowIndex, timestamp); continue; }
        const openTime = model.openAt.getTime() / 1000;
        const closeTime = model.closeAt.getTime() / 1000;
        if (timestamp < openTime || timestamp >= closeTime || timestamp + PAE_BAR_SECONDS > closeTime) {
          exclude(symbol, "NONREGULAR_OR_AFTER_CLOSE_ROW", date, rowIndex, timestamp); continue;
        }
        if (timestamp + PAE_BAR_SECONDS + PAE_DECISION_DELAY_SECONDS > request.asOf) {
          exclude(symbol, "INCOMPLETE_BAR", date, rowIndex, timestamp); continue;
        }
        if (!bounds || bounds.openTime < rangeStart) { exclude(symbol, "SESSION_OUTSIDE_REQUEST_RANGE", date, rowIndex, timestamp); continue; }
        if (conflicts.has(date)) { exclude(symbol, "TRADING_PERIOD_CONFLICT_ROW", date, rowIndex, timestamp); continue; }
        const { open, high, low, close, volume } = {
          open: quote.open[rowIndex], high: quote.high[rowIndex], low: quote.low[rowIndex], close: quote.close[rowIndex], volume: quote.volume[rowIndex],
        };
        if (open === null || high === null || low === null || close === null || volume === null) {
          if (timestamp === openTime && !firstOpenings.has(date)) firstOpenings.set(date, { row: null, rowIndex });
          exclude(symbol, "NULL_OHLCV", date, rowIndex, timestamp); continue;
        }
        const row = { time: timestamp, open, high, low, close, volume };
        if (timestamp === openTime && !firstOpenings.has(date)) firstOpenings.set(date, { row, rowIndex });
        const rows = rowsByDate.get(date) ?? [];
        rows.push(row);
        rowsByDate.set(date, rows);
      }
    };
    parseSnapshot();
    for (const [sessionDate, bounds] of expected) {
      if (bounds.openTime < rangeStart) { exclude(symbol, "SESSION_OUTSIDE_REQUEST_RANGE", sessionDate); continue; }
      const isCurrentPrefix = bounds.closeTime + PAE_DECISION_DELAY_SECONDS > request.asOf;
      if (isCurrentPrefix) report.warnings.push(`${symbol}:${sessionDate}:CURRENT_SESSION_PREFIX_ONLY`);
      if (conflicts.has(sessionDate)) { exclude(symbol, "TRADING_PERIOD_CONFLICT_SESSION", sessionDate); continue; }
      const bars = rowsByDate.get(sessionDate) ?? [];
      // Use the FIRST 09:30 row only. A duplicate later correction cannot repair an invalid opening.
      const firstOpening = firstOpenings.get(sessionDate);
      if (!firstOpening || !firstOpening.row) {
        exclude(symbol, "MISSING_OPENING_BAR", sessionDate); continue;
      }
      const opening = firstOpening.row;
      if (opening.open <= 0) {
        exclude(symbol, "INVALID_OPENING_BAR", sessionDate, firstOpening.rowIndex, opening.time); continue;
      }
      if (bars.length > 1000) { exclude(symbol, "SESSION_ROW_LIMIT_EXCEEDED", sessionDate); continue; }
      sessions.push({ session: { symbol, sessionDate, ...bounds, openingPrice: opening.open }, bars, priorSessionDates: previousDates(sessionDate) });
    }
  }
  if (sessions.length === 0) {
    report.warnings.push("NO_USABLE_SESSIONS");
    return report;
  }
  const history = {
    schemaVersion: "pae-history.v1",
    source: {
      name: "Yahoo recent raw 5m candles (provisional; corrected snapshots; opening-price proxy)",
      timestampConvention: "START", auctionPolicy: "UNKNOWN", receiptPolicy: "RECONSTRUCTED",
      reconstructionDelaySeconds: request.reconstructionDelaySeconds,
      calendarEvidence: "MODEL_NOT_AUDITED: getXtseSession modeled XTSE sessions, DST and early close; available Yahoo regular trading periods cross-checked. Exactly 20 prior modeled session dates, not 20 available dates.",
      auctionEvidence: "UNKNOWN: Yahoo intraday candles may include auctions. The first complete valid 09:30 row open is an opening-price PROXY, not proof of first continuous trading.",
      receiptEvidence: "UNMEASURED reconstruction delay, not historical receipts. Exact raw response hashes, endpoints and fetchedAt are retained in report.snapshots only. Corrected snapshots are NOT_POINT_IN_TIME; historical universe is missing.",
    }, sessions,
  };
  report.history = history;
  report.replay = buildPaeReplayReport(JSON.stringify(history), { mode: request.mode, asOf: request.asOf });
  report.warnings.push(...report.replay.warnings);
  return report;
}
