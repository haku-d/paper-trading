import { z } from "zod";

type QuoteRow = { rawQuote: unknown; quoteIndex: number };
const orderingSchema = z.object({ eventTime: z.number().finite().nonnegative() }).passthrough();

/** Order one equal-receipt batch before payload validation; never reorder receipt timestamps. */
export function orderPaeQuoteBatch(rows: readonly QuoteRow[]): QuoteRow[] | null {
  const ordered: Array<QuoteRow & { eventTime: number; updateId: string }> = [];
  for (const row of rows) {
    const parsed = orderingSchema.safeParse(row.rawQuote);
    // Without a usable event timestamp there is no trustworthy position within the batch.
    if (!parsed.success) return null;
    ordered.push({ ...row, eventTime: parsed.data.eventTime,
      updateId: typeof parsed.data.updateId === "string" ? parsed.data.updateId : "" });
  }
  ordered.sort((a, b) => a.eventTime - b.eventTime ||
    (a.updateId < b.updateId ? -1 : a.updateId > b.updateId ? 1 : 0) || a.quoteIndex - b.quoteIndex);
  return ordered.map(({ rawQuote, quoteIndex }) => ({ rawQuote, quoteIndex }));
}
