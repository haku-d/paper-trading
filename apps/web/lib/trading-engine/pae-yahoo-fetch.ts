import { createHash } from "node:crypto";
import { validatePaeYahooRequest, type PaeYahooRequest, type PaeYahooSnapshot } from "./pae-yahoo-contracts";
export { validatePaeYahooRequest } from "./pae-yahoo-contracts";

export const PAE_YAHOO_ATTEMPT_TIMEOUT_MS = 15_000;
export const PAE_YAHOO_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const PAE_YAHOO_TOTAL_MAX_BYTES = 32 * 1024 * 1024;
export interface PaeYahooFetchDependencies { fetch?: typeof globalThis.fetch }


class UnsafeResponse extends Error {}
class RetryableTransportFailure extends Error {}
const failure = () => new Error("Yahoo replay transport failed");
function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

async function attempt(endpoint: string, fetch: typeof globalThis.fetch, budget: { bytes: number }): Promise<Omit<PaeYahooSnapshot, "symbol">> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new RetryableTransportFailure());
    }, PAE_YAHOO_ATTEMPT_TIMEOUT_MS);
  });
  const consume = async (): Promise<Omit<PaeYahooSnapshot, "symbol">> => {
    const pendingResponse = fetch(endpoint, { method: "GET", credentials: "omit", redirect: "error", signal: controller.signal });
    // An injected fetch can ignore abort; dispose of any response arriving after the deadline.
    void pendingResponse.then((response) => { if (controller.signal.aborted) cancelBody(response); }, () => {});
    const response = await pendingResponse;
    if (controller.signal.aborted) throw new RetryableTransportFailure();
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      cancelBody(response);
      throw new UnsafeResponse();
    }
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > PAE_YAHOO_RESPONSE_MAX_BYTES || Number(length) > PAE_YAHOO_TOTAL_MAX_BYTES - budget.bytes)) {
      cancelBody(response);
      throw new UnsafeResponse();
    }
    if (!response.ok) {
      cancelBody(response);
      throw new RetryableTransportFailure();
    }
    if (!response.body) throw new UnsafeResponse();
    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const hash = createHash("sha256");
    const buffer = new Uint8Array(PAE_YAHOO_RESPONSE_MAX_BYTES);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (controller.signal.aborted) throw new RetryableTransportFailure();
      if (done) break;
      size += value.byteLength;
      budget.bytes += value.byteLength;
      if (size > PAE_YAHOO_RESPONSE_MAX_BYTES || budget.bytes > PAE_YAHOO_TOTAL_MAX_BYTES) throw new UnsafeResponse();
      buffer.set(value, size - value.byteLength);
      hash.update(value);
    }
    let responseText: string;
    try { responseText = decoder.decode(buffer.subarray(0, size)); } catch { throw new UnsafeResponse(); }
    try { JSON.parse(responseText); } catch { throw new UnsafeResponse(); }
    return { endpoint, fetchedAt: Math.floor(Date.now() / 1000), responseSha256: hash.digest("hex"), responseText };
  };
  try {
    // One race for the entire attempt avoids accumulating deadline listeners per chunk.
    return await Promise.race([consume(), deadline]);
  } catch (error) {
    if (error instanceof UnsafeResponse) throw error;
    throw new RetryableTransportFailure();
  } finally {
    clearTimeout(timer);
    controller.abort();
    // Cleanup must not extend the deadline if a hostile/failed stream stalls cancellation.
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

export async function fetchPaeYahooSnapshots(request: PaeYahooRequest, dependencies: PaeYahooFetchDependencies = {}): Promise<PaeYahooSnapshot[]> {
  validatePaeYahooRequest(request);
  // Own the validated values so caller mutation cannot change URLs after the first await.
  const frozen = { ...request, symbols: [...request.symbols] };
  const fetch = dependencies.fetch ?? globalThis.fetch;
  const budget = { bytes: 0 };
  const snapshots: PaeYahooSnapshot[] = [];
  for (const symbol of frozen.symbols) {
    let accepted = false;
    for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
      const endpoint = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&period1=${frozen.asOf - frozen.days * 86400}&period2=${frozen.asOf}&includePrePost=false`;
      try {
        snapshots.push({ symbol, ...await attempt(endpoint, fetch, budget) });
        accepted = true;
        break;
      } catch (error) {
        if (!(error instanceof RetryableTransportFailure)) throw failure();
      }
    }
    if (!accepted) throw failure();
  }
  return snapshots;
}
