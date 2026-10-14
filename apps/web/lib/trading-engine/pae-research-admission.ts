import { z } from "zod";
import { PaeControlEntryInputSchema, PaeEntryInputSchema } from "./pae-entry-config";
import { planPaeControlEntry, planPaeEntry } from "./pae-entry-planning";
import type { PaeControlEntryInput } from "./pae-control-contracts";
import { PaeExecutionQuoteSchema } from "./pae-execution";
import type { PaeEntryInput, PaeEntryResult } from "./pae-entry-contracts";
import { orderPaeQuoteBatch } from "./pae-quote-ordering";

const receiptSchema = z.object({ receivedTime: z.number().finite().nonnegative() });
const entryQuoteSchema = PaeEntryInputSchema.shape.quotes.element.strip();

/** Stops on the first terminal admission, so later corrupt quotes cannot erase a submitted IOC. */
export function preparePaeResearchAdmission(entry: PaeEntryInput, rawQuotes: readonly unknown[]): {
  entryInput: PaeEntryInput; result: PaeEntryResult | null; dataError: string | null;
} {
  return prepareAdmission(entry, rawQuotes, false);
}

export function preparePaeControlResearchAdmission(entry: PaeControlEntryInput, rawQuotes: readonly unknown[]): {
  entryInput: PaeControlEntryInput; result: PaeEntryResult | null; dataError: string | null;
} {
  return prepareAdmission(entry, rawQuotes, true);
}

function prepareAdmission<T extends PaeEntryInput>(entry: T, rawQuotes: readonly unknown[], controlled: boolean): {
  entryInput: T; result: PaeEntryResult | null; dataError: string | null;
} {
  const planner = controlled ? planPaeControlEntry : planPaeEntry;
  if (!(controlled ? PaeControlEntryInputSchema : PaeEntryInputSchema).safeParse(entry).success) {
    return { entryInput: entry, result: planner(entry), dataError: null };
  }
  const fail = (reason: string) => ({ entryInput: entry, result: null, dataError: reason });
  const horizon = entry.asOf;
  const deadline = entry.signal.barEndTime + 5;
  // Resolve setup at signal availability, not the reporting horizon: timely quotes
  // must still be replayed before a later horizon can expire an otherwise valid entry.
  const signalCandidate: T = { ...entry, quotes: [], asOf: Math.min(horizon, entry.signal.decisionTime) };
  const signalResult = planner(signalCandidate);
  if (signalResult.status !== "WAITING_FOR_QUOTE") {
    return { entryInput: signalCandidate, result: signalResult, dataError: null };
  }
  const rows = rawQuotes.flatMap((raw, index) => {
    const receipt = receiptSchema.safeParse(raw);
    if (receipt.success && (receipt.data.receivedTime > horizon || receipt.data.receivedTime >= deadline || receipt.data.receivedTime < entry.signal.decisionTime)) return [];
    return [{ raw, index, receipt }];
  });
  const projected: PaeEntryInput["quotes"][number][] = [];
  let lastReceipt = -Infinity, checks = 0;
  for (let index = 0; index < rows.length;) {
    const row = rows[index];
    if (!row.receipt.success) return fail("INVALID_ADMISSION_QUOTE_ROW");
    const time = row.receipt.data.receivedTime;
    if (time < lastReceipt) return fail("OUT_OF_ORDER_ADMISSION_QUOTES");
    lastReceipt = time;
    const batch: Array<{ rawQuote: unknown; quoteIndex: number }> = [];
    while (index < rows.length) {
      const next = rows[index];
      if (!next.receipt.success || next.receipt.data.receivedTime !== time) break;
      batch.push({ rawQuote: next.raw, quoteIndex: next.index }); index++;
    }
    const ordered = orderPaeQuoteBatch(batch);
    if (!ordered) return fail("INVALID_ADMISSION_QUOTE_ROW");
    for (const { rawQuote } of ordered) {
      const parsed = PaeExecutionQuoteSchema.safeParse(rawQuote);
      if (!parsed.success) return fail("INVALID_ADMISSION_QUOTE_ROW");
      const quote = parsed.data;
      if (quote.symbol !== entry.session.symbol || quote.marketState === "HALTED") continue;
      if (++checks > 1000) return fail("ADMISSION_WORKLOAD_LIMIT");
      projected.push(entryQuoteSchema.parse(quote));
      const candidate: T = { ...entry, quotes: projected, asOf: time };
      const result = planner(candidate);
      if (result.status !== "WAITING_FOR_QUOTE") return { entryInput: candidate, result, dataError: null };
    }
  }
  const candidate: T = { ...entry, quotes: projected };
  return { entryInput: candidate, result: planner(candidate), dataError: null };
}
