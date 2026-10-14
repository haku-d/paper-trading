import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validatePaeYahooRequest as validateSharedRequest, type PaeYahooRequest } from "../pae-yahoo-contracts";
import { fetchPaeYahooSnapshots, validatePaeYahooRequest } from "../pae-yahoo-fetch";

const request: PaeYahooRequest = { symbols: ["BB.TO"], days: 30, mode: "BOTH", asOf: 1780000000, reconstructionDelaySeconds: 1 };
const bytes = (text: string) => new TextEncoder().encode(text);
function streamed(chunks: Uint8Array[], headers?: HeadersInit) {
  return new Response(new ReadableStream<Uint8Array>({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } }), { headers });
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe("bounded Yahoo snapshots", () => {
  it.each([
    { symbols: [] }, { symbols: new Array(1) }, { symbols: ["bb.TO"] }, { symbols: ["BB"] }, { symbols: ["../BB.TO"] },
    { symbols: ["BB.TO", "BB.TO"] }, { symbols: Array.from({ length: 21 }, (_, i) => `A${i}.TO`) },
    { days: 0 }, { days: 61 }, { days: 1.5 }, { mode: "OTHER" }, { asOf: NaN }, { asOf: Infinity },
    { reconstructionDelaySeconds: undefined }, { reconstructionDelaySeconds: -1 }, { reconstructionDelaySeconds: 3601 },
  ])("rejects invalid input before fetch: %j", async (override) => {
    const fetch = vi.fn();
    await expect(fetchPaeYahooSnapshots({ ...request, ...override } as PaeYahooRequest, { fetch })).rejects.toThrow("Invalid Yahoo replay request");
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    { asOf: 0 }, { asOf: -1 }, { asOf: 1780000000.5 }, { asOf: 1e20 },
    { asOf: 86400, days: 1 }, { asOf: 1 },
    { asOf: Date.parse("2026-10-15T00:00:00Z") / 1000 },
    { symbols: ["^BB.TO"] }, { symbols: ["A".repeat(62) + ".TO"] },
    { host: "private malicious value" }, { [Symbol("private")]: true },
  ])("shared validation and transport reject unsafe request without fetch: %j", async (override) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-14T00:00:00Z"));
    const input = { ...request, ...override };
    expect(() => validateSharedRequest(input)).toThrow(/^Invalid Yahoo replay request$/);
    const fetch = vi.fn();
    await expect(fetchPaeYahooSnapshots(input, { fetch })).rejects.toThrow(/^Invalid Yahoo replay request$/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reexports the shared validator and accepts exact symbol/time boundaries", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-14T00:00:00Z"));
    expect(validatePaeYahooRequest).toBe(validateSharedRequest);
    const now = Date.now() / 1000;
    expect(() => validateSharedRequest({ ...request, symbols: ["A".repeat(61) + ".TO"], asOf: now + 300 })).not.toThrow();
    expect(() => validateSharedRequest({ ...request, asOf: now + 301 })).toThrow(/^Invalid Yahoo replay request$/);
    expect(() => validateSharedRequest({ ...request, asOf: 86401, days: 1 })).not.toThrow();
  });
  it("retains exact split UTF-8 text and byte hash with fixed no-credential request", async () => {
    const text = ' {"label":"é","rows":[null]}\n';
    const data = bytes(text);
    const fetch = vi.fn().mockResolvedValue(streamed([data.slice(0, 13), data.slice(13)]));
    const result = await fetchPaeYahooSnapshots(request, { fetch });
    expect(result[0]).toMatchObject({ symbol: "BB.TO", responseText: text, responseSha256: createHash("sha256").update(data).digest("hex") });
    expect(Number.isInteger(result[0].fetchedAt)).toBe(true);
    expect(fetch.mock.calls[0][0]).toBe(`https://query1.finance.yahoo.com/v8/finance/chart/BB.TO?interval=5m&period1=${request.asOf - 30 * 86400}&period2=${request.asOf}&includePrePost=false`);
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: "GET", redirect: "error", credentials: "omit", signal: expect.any(AbortSignal) });
    expect(fetch.mock.calls[0][1].headers).toBeUndefined();
  });
  it.each(["network", "http"])("falls back once on %s and processes symbols sequentially", async (kind) => {
    const fetch = vi.fn();
    if (kind === "network") fetch.mockRejectedValueOnce(new Error("secret"));
    else fetch.mockResolvedValueOnce(new Response("secret", { status: 503 }));
    fetch.mockResolvedValue(new Response("{}"));
    // Each successful response needs its own consumable body.
    fetch.mockImplementationOnce(async () => new Response("{}"));
    fetch.mockImplementationOnce(async () => new Response("{}"));
    const result = await fetchPaeYahooSnapshots({ ...request, symbols: ["BB.TO", "CNR.TO"] }, { fetch });
    expect(result.map((s) => s.symbol)).toEqual(["BB.TO", "CNR.TO"]);
    expect(fetch.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(["query1.finance.yahoo.com", "query2.finance.yahoo.com", "query1.finance.yahoo.com"]);
  });
  it("stops after two failed hosts without leaking errors", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("private source payload"));
    await expect(fetchPaeYahooSnapshots(request, { fetch })).rejects.toThrow(/^Yahoo replay transport failed$/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each([
    () => streamed([new Uint8Array([0xff])]),
    () => streamed([new Uint8Array([0x22, 0xc3])]),
    () => new Response("secret malformed JSON"),
    () => new Response("{}", { headers: { "content-length": "2097153" } }),
    () => new Response("{}", { headers: { "content-length": "invalid" } }),
    () => streamed([new Uint8Array(1048576), new Uint8Array(1048577)]),
    () => new Response(null),
    () => new Response("{}", { status: 302, headers: { location: "http://localhost/secret" } }),
  ])("rejects unsafe response without retry", async (response) => {
    const fetch = vi.fn().mockImplementation(async () => response());
    await expect(fetchPaeYahooSnapshots(request, { fetch })).rejects.toThrow(/^Yahoo replay transport failed$/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("accepts exactly 2 MiB and rejects total input above 32 MiB", async () => {
    const text = '"' + "a".repeat(2 * 1024 * 1024 - 2) + '"';
    const fetch = vi.fn().mockImplementation(async () => streamed([bytes(text)]));
    await expect(fetchPaeYahooSnapshots(request, { fetch })).resolves.toHaveLength(1);
    await expect(fetchPaeYahooSnapshots({ ...request, symbols: Array.from({ length: 16 }, (_, i) => `A${i}.TO`) }, { fetch })).resolves.toHaveLength(16);
    fetch.mockClear();
    await expect(fetchPaeYahooSnapshots({ ...request, symbols: Array.from({ length: 17 }, (_, i) => `A${i}.TO`) }, { fetch })).rejects.toThrow(/^Yahoo replay transport failed$/);
    expect(fetch).toHaveBeenCalledTimes(17);
  });
  it("counts failed-stream bytes against the shared budget", async () => {
    const text = '"' + "a".repeat(2 * 1024 * 1024 - 2) + '"';
    let calls = 0;
    const fetch = vi.fn().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(bytes(text)); },
        pull(controller) { controller.error(new Error("private body failure")); },
      }));
      return streamed([bytes(text)]);
    });
    await expect(fetchPaeYahooSnapshots({ ...request, symbols: Array.from({ length: 16 }, (_, i) => `A${i}.TO`) }, { fetch })).rejects.toThrow(/^Yahoo replay transport failed$/);
    expect(fetch).toHaveBeenCalledTimes(17);
  });
  it("freezes validated symbols across awaits", async () => {
    const input = { ...request, symbols: ["BB.TO", "CNR.TO"] };
    const fetch = vi.fn().mockImplementation(async () => {
      input.symbols[1] = "http://localhost";
      input.asOf = 0;
      return new Response("{}");
    });
    const snapshots = await fetchPaeYahooSnapshots(input, { fetch });
    expect(snapshots[1].symbol).toBe("CNR.TO");
    expect(snapshots[1].endpoint).toContain(`period2=${request.asOf}`);
  });
  it.each(["headers", "body"])("aborts a stalled %s attempt at 15 seconds", async (stage) => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const fetch = vi.fn().mockImplementation(async (_url, init) => {
      signals.push(init.signal);
      if (stage === "headers") return new Promise(() => {});
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes("{")); } }));
    });
    const pending = fetchPaeYahooSnapshots(request, { fetch });
    const assertion = expect(pending).rejects.toThrow(/^Yahoo replay transport failed$/);
    await vi.advanceTimersByTimeAsync(30000);
    await assertion;
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
