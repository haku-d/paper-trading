import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GetBarsForPeriod } from "../../trading-engine/v2-calibration-acquisition";
import { getResearchBarsForPeriod } from "../yahoo-research-archive";

function payload(interval = "5m") {
  return { chart: { error: null, result: [{
    meta: { symbol: "SHOP.TO", currency: "CAD", exchangeName: "TOR", dataGranularity: interval, arbitraryMetadata: { retained: true } },
    timestamp: [1787578200, 1787578500],
    indicators: { quote: [{ open: [10, 11], high: [12, 13], low: [9, 10], close: [11, 12], volume: [0, 25] }] },
  }] } };
}

const retrieve: GetBarsForPeriod = getResearchBarsForPeriod;
const fetchMock = vi.fn<typeof fetch>();
const call = (interval = "5m") => getResearchBarsForPeriod("SHOP.TO", interval, 1787578200, 1787664600);

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("research-only Yahoo historical transport", () => {
  it.each(["5m", "1d"])("parses real %s JSON and preserves the exact decoded body and selected headers", async interval => {
    const body = ` \n${JSON.stringify(payload(interval), null, 2)}\n `;
    fetchMock.mockResolvedValue(new Response(body, { status: 200, headers: {
      "content-type": "application/json", "retry-after": "3", date: "Tue, 13 Oct 2026 00:00:00 GMT", "set-cookie": "not-archived",
    } }));
    const response = await retrieve("SHOP.TO", interval, 1787578200, 1787664600) as Awaited<ReturnType<typeof getResearchBarsForPeriod>>;
    expect(response.bars).toEqual([
      { time: 1787578200, open: 10, high: 12, low: 9, close: 11, volume: 0 },
      { time: 1787578500, open: 11, high: 13, low: 10, close: 12, volume: 25 },
    ]);
    expect(response.meta).toEqual({ symbol: "SHOP.TO", currency: "CAD", exchange: "TOR", interval, range: "1787578200:1787664600" });
    expect(response.transport).toEqual({
      url: `https://query1.finance.yahoo.com/v8/finance/chart/SHOP.TO?interval=${interval}&period1=1787578200&period2=1787664600&includePrePost=false`,
      status: 200, headers: { "content-type": "application/json", "retry-after": "3", date: "Tue, 13 Oct 2026 00:00:00 GMT" }, body,
    });
    expect(response.normalizationIssues).toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
    const options = fetchMock.mock.calls[0][1]!;
    expect(options).toEqual({ signal: expect.any(AbortSignal), redirect: "error", credentials: "omit", cache: "no-store" });
    expect(options.signal!.aborted).toBe(false);
  });

  it.each([429, 500])("archives HTTP %s without parsing, retry or fallback", async status => {
    const body = " \n<html>rate limited</html>\n";
    fetchMock.mockResolvedValue(new Response(body, { status, headers: { "retry-after": "250" } }));
    expect(await call()).toMatchObject({ bars: null, meta: null, transport: { status, body, headers: { "retry-after": "250" } }, error: `Error: Yahoo HTTP ${status}` });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["{broken JSON", '{"chart":{"error":{"code":"Not Found","description":"no symbol"},"result":null}}', '{"chart":{"error":null,"result":[]}}', '{}'])("archives parse/chart failure verbatim: %s", async body => {
    fetchMock.mockResolvedValue(new Response(body));
    const response = await call();
    expect(response).toMatchObject({ bars: null, meta: null, transport: { status: 200, body }, error: expect.any(String) });
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["open", "high", "low", "close", "volume"] as const)("preserves a null %s as an invalid row, not a fabricated candle", async field => {
    const data = payload();
    (data.chart.result[0].indicators.quote[0][field] as (number | null)[])[0] = null;
    const body = JSON.stringify(data);
    fetchMock.mockResolvedValue(new Response(body));
    const response = await call();
    expect(response.bars).toHaveLength(2);
    expect(response.bars![0][field]).toBeNull();
    expect(response.normalizationIssues).toContain(`Row 0: missing or invalid ${field}`);
    expect(response.transport.body).toBe(body);
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("fails coverage for missing volume arrays rather than substituting zero", async () => {
    const data = payload();
    Reflect.deleteProperty(data.chart.result[0].indicators.quote[0], "volume");
    const body = JSON.stringify(data);
    fetchMock.mockResolvedValue(new Response(body));
    expect(await call()).toMatchObject({ bars: null, meta: null, transport: { body }, normalizationIssues: expect.arrayContaining(["Invalid volume array length", "Row 0: missing or invalid volume"]), error: expect.any(String) });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not infer symbol, currency, venue or requested granularity from missing metadata", async () => {
    const data = payload();
    data.chart.result[0].meta = {} as ReturnType<typeof payload>["chart"]["result"][number]["meta"];
    fetchMock.mockResolvedValue(new Response(JSON.stringify(data)));
    expect(await call()).toMatchObject({ meta: { symbol: null, currency: null, exchange: null, interval: null }, normalizationIssues: expect.arrayContaining(["Missing metadata: interval"]) });
  });

  it("reports actual provider granularity and currency even when different from the request", async () => {
    const data = payload("1d");
    data.chart.result[0].meta.currency = "USD";
    data.chart.result[0].meta.exchangeName = "NMS";
    fetchMock.mockResolvedValue(new Response(JSON.stringify(data)));
    expect(await call()).toMatchObject({ meta: { interval: "1d", currency: "USD", exchange: "NMS" } });
  });

  it("returns serializable transport-only failure without retries", async () => {
    fetchMock.mockRejectedValue(new TypeError("connection refused"));
    expect(await call()).toMatchObject({ bars: null, meta: null, transport: { status: null, headers: {}, body: null }, error: "TypeError: connection refused" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("uses a real 20-second timeout signal for the fetch", async () => {
    fetchMock.mockImplementation(async (_url, options) => {
      expect(options!.signal).toBeInstanceOf(AbortSignal);
      expect(options!.signal!.aborted).toBe(false);
      throw new DOMException("request timed out", "TimeoutError");
    });
    expect(await call()).toMatchObject({ transport: { body: null, status: null }, error: "TimeoutError: request timed out" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps the timeout active while reading a stalled body, preserving response headers", async () => {
    let cancelled = false;
    fetchMock.mockImplementation(async (_url, options) => {
      expect(options!.signal).toBeInstanceOf(AbortSignal);
      // A real stalled stream: the transport must cancel it on the native timeout.
      return new Response(new ReadableStream<Uint8Array>({ cancel: () => { cancelled = true; } }), {
        headers: { "content-type": "application/json" },
      });
    });
    const startedAt = performance.now();
    const response = await call();
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(19000);
    expect(cancelled).toBe(true);
    expect(response).toMatchObject({ bars: null, meta: null, transport: { status: 200, body: null, headers: { "content-type": "application/json" } }, error: expect.stringContaining("TimeoutError") });
    expect(fetchMock).toHaveBeenCalledOnce();
  }, 25000);

  it.each([true, false])("cancels oversized bodies and retains only a marked 64KiB prefix (single chunk: %s)", async singleChunk => {
    const limit = 4 * 1024 * 1024;
    const prefix = "p".repeat(64 * 1024);
    const chunks = singleChunk
      ? [new TextEncoder().encode(prefix + "x".repeat(limit + 1 - prefix.length))]
      : [new TextEncoder().encode(prefix), new Uint8Array(limit - prefix.length), new Uint8Array(1)];
    let index = 0;
    let cancelled = false;
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(chunks[index++]); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }), { headers: { "content-type": "application/json", "retry-after": "2" } }));
    const response = await call();
    expect(response).toMatchObject({ bars: null, meta: null, transport: {
      status: 200, body: prefix, bodyTruncated: true, receivedBytes: limit + 1, bodyLimitBytes: limit,
      headers: { "content-type": "application/json", "retry-after": "2" },
    }, error: expect.stringContaining("retained prefix only") });
    expect(cancelled).toBe(true);
    expect(index).toBe(chunks.length);
    expect(response).not.toHaveProperty("normalizationIssues");
    expect(response.transport).not.toHaveProperty("bodySha256");
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("accepts exactly 4MiB without truncation and preserves the entire decoded body", async () => {
    const body = "x".repeat(4 * 1024 * 1024);
    fetchMock.mockResolvedValue(new Response(body, { status: 500 }));
    const response = await call();
    expect(response.transport.body).toBe(body);
    expect(response.transport).not.toHaveProperty("bodyTruncated");
    expect(response.error).toBe("Error: Yahoo HTTP 500");
  });

  it("preserves exact UTF-8 text across stream chunk boundaries", async () => {
    const body = ` \n${JSON.stringify(payload()).replace("retained", "été😀retained")}\n `;
    const bytes = new TextEncoder().encode(body);
    let index = 0;
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < bytes.length) controller.enqueue(bytes.subarray(index, ++index));
        else controller.close();
      },
    })));
    const response = await call();
    expect(response.transport.body).toBe(body);
    expect(response.bars).toHaveLength(2);
    expect(response.normalizationIssueCount).toBe(0);
    expect(response.transport).not.toHaveProperty("bodyTruncated");
  });

  it("rejects 10001 timestamps before allocating normalized candles or issues", async () => {
    const data = payload();
    data.chart.result[0].timestamp = Array(10001).fill(1787578200);
    // Quote arrays remain mismatched: their issues must never be generated.
    const body = JSON.stringify(data);
    fetchMock.mockResolvedValue(new Response(body));
    const response = await call();
    expect(response).toMatchObject({ bars: null, meta: null, transport: { body }, error: "Error: Yahoo chart exceeds 10000 timestamp rows" });
    expect(response).not.toHaveProperty("normalizationIssues");
    expect(response).not.toHaveProperty("normalizationIssueCount");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("caps issue strings at 100 while counting every invalid value at the 10000-row limit", async () => {
    const data = payload();
    data.chart.result[0].timestamp = Array(10000).fill(null);
    const quote = data.chart.result[0].indicators.quote[0];
    for (const field of ["open", "high", "low", "close", "volume"] as const) quote[field] = Array(10000).fill(null);
    const body = JSON.stringify(data);
    fetchMock.mockResolvedValue(new Response(body));
    const response = await call();
    expect(response.bars).toHaveLength(10000);
    expect(response.normalizationIssues).toHaveLength(100);
    expect(response.normalizationIssueCount).toBe(60000);
    expect(response.normalizationIssues![0]).toBe("Row 0: missing or invalid time");
    expect(response.normalizationIssues![99]).toBe("Row 16: missing or invalid low");
    expect(response.bars![9999]).toEqual({ time: null, open: null, high: null, low: null, close: null, volume: null });
    expect(response.transport.body).toBe(body);
  });

  it("rejects invalid bounds/intervals without any HTTP request", async () => {
    expect(await call("1m")).toMatchObject({ bars: null, error: expect.stringContaining("Invalid historical") });
    expect(await getResearchBarsForPeriod("SHOP.TO", "5m", 20, 10)).toMatchObject({ bars: null, transport: { body: null } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
