import { describe, expect, it } from "vitest";
import { orderPaeQuoteBatch } from "../pae-quote-ordering";

describe("equal-receipt metadata ordering", () => {
  it("orders event time, source ID and stable row index without touching payloads", () => {
    const rows = [
      { rawQuote: { eventTime: 2, updateId: "a", bid: "malformed-but-later" }, quoteIndex: 0 },
      { rawQuote: { eventTime: 1, updateId: "z" }, quoteIndex: 1 },
      { rawQuote: { eventTime: 1, updateId: "a" }, quoteIndex: 3 },
      { rawQuote: { eventTime: 1, updateId: "a" }, quoteIndex: 2 },
    ];
    expect(orderPaeQuoteBatch(rows)?.map(row => row.quoteIndex)).toEqual([2, 3, 1, 0]);
    expect(rows.map(row => row.quoteIndex)).toEqual([0, 1, 3, 2]);
  });
  it("places unusable source IDs conservatively before usable equal-event IDs", () => {
    expect(orderPaeQuoteBatch([
      { rawQuote: { eventTime: 1, updateId: "a" }, quoteIndex: 0 },
      { rawQuote: { eventTime: 1, updateId: 123 }, quoteIndex: 1 },
    ])?.map(row => row.quoteIndex)).toEqual([1, 0]);
  });
  it.each([{}, null, { eventTime: -1 }, { eventTime: Infinity }, { eventTime: "1" }])("cannot order invalid event metadata: %j", rawQuote => {
    expect(orderPaeQuoteBatch([{ rawQuote, quoteIndex: 0 }])).toBeNull();
  });
  it("allows an empty batch", () => expect(orderPaeQuoteBatch([])).toEqual([]));
});
