import type { Bar, BarMeta } from "./types";

export interface ResearchTransport {
  url: string;
  status: number | null;
  headers: Record<string, string>;
  body: string | null;
  bodyTruncated?: true;
  receivedBytes?: number;
  bodyLimitBytes?: number;
}

type ResearchBar = { [K in keyof Bar]: number | null };
type ResearchMeta = { [K in keyof BarMeta]: string | null };
export interface ResearchBarsResponse {
  bars: ResearchBar[] | null;
  meta: ResearchMeta | null;
  transport: ResearchTransport;
  normalizationIssues?: string[];
  normalizationIssueCount?: number;
  error?: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Malformed Yahoo chart object");
  return value as Record<string, unknown>;
}

function providedString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

const BODY_LIMIT_BYTES = 4 * 1024 * 1024;
const PREFIX_BYTES = 64 * 1024;
const ROW_LIMIT = 10000;
const ISSUE_LIMIT = 100;

async function readBoundedBody(response: Response, signal: AbortSignal, transport: ResearchTransport): Promise<string> {
  signal.throwIfAborted();
  if (!response.body) return "";
  const reader = response.body.getReader();
  // One fixed buffer avoids retaining arbitrarily many small stream chunks.
  const bytes = new Uint8Array(BODY_LIMIT_BYTES);
  let receivedBytes = 0;
  const cancel = (reason: unknown) => { void reader.cancel(reason).catch(() => {}); };
  const abort = () => cancel(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return new TextDecoder().decode(bytes.subarray(0, receivedBytes));
      const previousBytes = receivedBytes;
      receivedBytes += value.byteLength;
      if (receivedBytes > BODY_LIMIT_BYTES) {
        // Keep only the prefix, including bytes from a first oversized chunk.
        if (previousBytes < PREFIX_BYTES) bytes.set(value.subarray(0, PREFIX_BYTES - previousBytes), previousBytes);
        transport.body = new TextDecoder().decode(bytes.subarray(0, PREFIX_BYTES));
        transport.bodyTruncated = true;
        transport.receivedBytes = receivedBytes;
        transport.bodyLimitBytes = BODY_LIMIT_BYTES;
        cancel("Decoded body byte limit exceeded");
        throw new Error(`Yahoo decoded body exceeds ${BODY_LIMIT_BYTES} bytes (received ${receivedBytes}); retained prefix only`);
      }
      bytes.set(value, previousBytes);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

// Research-only: one unauthenticated HTTP request, never the production fallback adapter.
export async function getResearchBarsForPeriod(
  symbol: string,
  interval: string,
  period1: number,
  period2: number,
): Promise<ResearchBarsResponse> {
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`);
  url.search = new URLSearchParams({ interval, period1: String(period1), period2: String(period2), includePrePost: "false" }).toString();
  const transport: ResearchTransport = { url: url.toString(), status: null, headers: {}, body: null };
  try {
    if (!["5m", "1d"].includes(interval) || !symbol.trim() || !Number.isSafeInteger(period1) || !Number.isSafeInteger(period2) || period1 < 0 || period2 <= period1) {
      throw new Error("Invalid historical symbol, interval or period bounds");
    }
    // The same signal remains active through the bounded body reader.
    const signal = AbortSignal.timeout(20000);
    const response = await fetch(transport.url, { signal, redirect: "error", credentials: "omit", cache: "no-store" });
    transport.status = response.status;
    for (const name of ["content-type", "retry-after", "date"]) {
      const value = response.headers.get(name);
      if (value !== null) transport.headers[name] = value;
    }
    transport.body = await readBoundedBody(response, signal, transport);
    signal.throwIfAborted();
    if (!response.ok) throw new Error(`Yahoo HTTP ${response.status}`);

    const chart = object(object(JSON.parse(transport.body)).chart);
    if (chart.error != null) throw new Error(`Yahoo chart error: ${JSON.stringify(chart.error)}`);
    if (!Array.isArray(chart.result) || chart.result.length !== 1) throw new Error("Missing or ambiguous Yahoo chart result");
    const result = object(chart.result[0]);
    const rawMeta = object(result.meta);
    if (!Array.isArray(result.timestamp)) throw new Error("Missing Yahoo chart timestamps");
        if (result.timestamp.length > ROW_LIMIT) throw new Error(`Yahoo chart exceeds ${ROW_LIMIT} timestamp rows`);
    const quotes = object(result.indicators).quote;
    if (!Array.isArray(quotes) || quotes.length !== 1) throw new Error("Missing or ambiguous Yahoo quote indicators");
    const quote = object(quotes[0]);
    const normalizationIssues: string[] = [];
    let normalizationIssueCount = 0;
    const issue = (message: () => string) => {
      normalizationIssueCount++;
      if (normalizationIssues.length < ISSUE_LIMIT) normalizationIssues.push(message());
    };
    let malformedArrays = false;
    const fields = ["open", "high", "low", "close", "volume"] as const;
    for (const field of fields) {
      if (!Array.isArray(quote[field]) || quote[field].length !== result.timestamp.length) {
        malformedArrays = true;
                issue(() => `Invalid ${field} array length`);
      }
    }
    const number = (value: unknown, row: number, field: string): number | null => {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      issue(() => `Row ${row}: missing or invalid ${field}`);
      return null;
    };
    const bars = result.timestamp.map((time, row): ResearchBar => {
      const bar: ResearchBar = { time: number(time, row, "time"), open: null, high: null, low: null, close: null, volume: null };
      for (const field of fields) {
        const values = quote[field];
        bar[field] = number(Array.isArray(values) ? values[row] : null, row, field);
      }
      return bar;
    });
    const meta: ResearchMeta = {
      symbol: providedString(rawMeta.symbol), currency: providedString(rawMeta.currency),
      exchange: providedString(rawMeta.exchangeName), interval: providedString(rawMeta.dataGranularity),
      // Range describes the explicit request when Yahoo supplies no range label.
      range: providedString(rawMeta.range) ?? `${period1}:${period2}`,
    };
    for (const field of ["symbol", "currency", "exchange", "interval"] as const) {
      if (meta[field] === null) issue(() => `Missing metadata: ${field}`);
    }
    // A mismatched array must fail strict coverage even if all indexed rows were valid.
    if (malformedArrays) {
      return { bars: null, meta: null, transport, normalizationIssues, normalizationIssueCount, error: "Malformed Yahoo candle arrays" };
    }
    return { bars, meta, transport, normalizationIssues, normalizationIssueCount };
  } catch (error) {
    return { bars: null, meta: null, transport, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}
