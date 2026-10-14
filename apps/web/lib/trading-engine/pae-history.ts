import { z } from "zod";
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS, type PaeBar, type PaeSession } from "./pae-contracts";
import { detectPaeBase } from "./pae-detector";

const epoch = z.number().finite().refine((value) => Number.isFinite(new Date(value * 1000).getTime()), "Invalid Unix-second timestamp");
const evidence = z.string().min(1).max(2000).optional();
const sourceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  timestampConvention: z.enum(["START", "END"]),
  auctionPolicy: z.enum(["EXCLUDED", "UNKNOWN"]),
  receiptPolicy: z.enum(["RECORDED", "RECONSTRUCTED"]),
  reconstructionDelaySeconds: z.number().finite().min(0).max(3600).optional(),
  calendarEvidence: evidence,
  auctionEvidence: evidence,
  receiptEvidence: evidence,
}).strict();
const sessionSchema = z.object({
  symbol: z.string().trim().min(1).max(100),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  openTime: epoch,
  closeTime: epoch,
  openingPrice: z.number().finite().positive(),
}).strict();
const rowSchema = z.object({
  time: epoch,
  receivedTime: epoch.optional(),
  quality: z.enum(["CONTINUOUS", "AUCTION_CONTAMINATED", "SYNTHETIC", "HALTED"]).optional(),
  open: z.number().finite(), high: z.number().finite(), low: z.number().finite(),
  close: z.number().finite(), volume: z.number().finite(),
}).strict();
const historySchema = z.object({
  schemaVersion: z.literal("pae-history.v1"),
  source: sourceSchema,
  sessions: z.array(z.object({
    session: sessionSchema,
    bars: z.array(rowSchema).max(1000),
    priorSessionDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).length(20).optional(),
  }).strict()).min(1).max(5000),
}).strict().superRefine((data, ctx) => {
  const recorded = data.source.receiptPolicy === "RECORDED";
  if (recorded === (data.source.reconstructionDelaySeconds !== undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Receipt policy requires recorded rows OR an explicit reconstruction delay, not both" });
  }
  for (const [index, entry] of data.sessions.entries()) {
    for (const [dateIndex, date] of (entry.priorSessionDates ?? []).entries()) {
      const milliseconds = Date.parse(`${date}T00:00:00Z`);
      if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== date ||
        date >= entry.session.sessionDate || (dateIndex > 0 && date <= entry.priorSessionDates![dateIndex - 1])) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sessions", index, "priorSessionDates", dateIndex], message: "Prior calendar dates must be real, strictly ascending and before the session date" });
      }
    }
    if (entry.bars.some((bar) => recorded !== (bar.receivedTime !== undefined))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sessions", index, "bars"], message: "Row receipts contradict the declared receipt policy" });
    }
  }
});

export interface PaeHistoryIssue {
  code: string;
  barIndex: number | null;
  endTime: number | null;
}
export interface PaeHistoryAudit {
  expectedBarCount: number;
  observedBarCount: number;
  missingEndTimes: number[];
  issues: PaeHistoryIssue[];
  completeThroughAsOf: boolean;
  fullSessionObserved: boolean;
}
export interface PaeHistoryDataset {
  schemaVersion: "pae-history.v1";
  source: z.infer<typeof sourceSchema>;
  warnings: string[];
  sessions: Array<{ session: PaeSession; bars: PaeBar[]; asOf: number; audit: PaeHistoryAudit; priorSessionDates?: string[] }>;
}

function auditSession(session: PaeSession, bars: readonly PaeBar[], asOf: number): PaeHistoryAudit {
  const issues: PaeHistoryIssue[] = [];
  const seen = new Set<number>();
  let previous: PaeBar | undefined;
  let observedBarCount = 0;
  for (const [barIndex, bar] of bars.entries()) {
    if (Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime) > asOf) continue;
    observedBarCount += 1;
    const add = (code: string) => issues.push({ code, barIndex, endTime: bar.endTime });
    if (bar.receivedTime < bar.endTime) add("INVALID_TIMESTAMP");
    if (bar.endTime <= session.openTime || bar.endTime > session.closeTime) add("BAR_OUTSIDE_SESSION");
    if ((bar.endTime - session.openTime) % PAE_BAR_SECONDS !== 0) add("MISALIGNED_BAR");
    if (seen.has(bar.endTime)) add("DUPLICATE_BAR");
    if (previous && (bar.endTime <= previous.endTime || bar.receivedTime < previous.receivedTime)) add("OUT_OF_ORDER_BAR");
    if (bar.quality !== "CONTINUOUS") add("NON_CONTINUOUS_BAR");
    if (
      [bar.open, bar.high, bar.low, bar.close, bar.volume].some((value) => value <= 0) ||
      bar.high < Math.max(bar.open, bar.close, bar.low) || bar.low > Math.min(bar.open, bar.close)
    ) add("INVALID_OHLCV");
    if (bar.endTime === session.openTime + PAE_BAR_SECONDS && bar.open !== session.openingPrice) add("OPENING_PRICE_MISMATCH");
    seen.add(bar.endTime);
    previous = bar;
  }
  const horizon = Math.min(session.closeTime, asOf - PAE_DECISION_DELAY_SECONDS);
  const expectedBarCount = Math.max(0, Math.floor((horizon - session.openTime) / PAE_BAR_SECONDS));
  const missingEndTimes = Array.from({ length: expectedBarCount }, (_, i) => session.openTime + (i + 1) * PAE_BAR_SECONDS)
    .filter((time) => !seen.has(time));
  for (const endTime of missingEndTimes) issues.push({ code: "MISSING_BAR", barIndex: null, endTime });
  const completeThroughAsOf = issues.length === 0;
  return {
    expectedBarCount, observedBarCount, missingEndTimes, issues, completeThroughAsOf,
    fullSessionObserved: completeThroughAsOf && horizon >= session.closeTime,
  };
}

/** Validates declared historical provenance, normalizes labels and audits without sorting or filling. */
export function adaptPaeHistory(raw: unknown, requestedAsOf?: number): PaeHistoryDataset {
  const data = historySchema.parse(raw);
  if (requestedAsOf !== undefined && !epoch.safeParse(requestedAsOf).success) throw new Error("Invalid PAE history asOf");
  const warnings = ["PROVENANCE_DECLARATIONS_NOT_VERIFIED", "POINT_IN_TIME_UNIVERSE_NOT_AUDITED"];
  if (!data.source.calendarEvidence) warnings.push("CALENDAR_EVIDENCE_NOT_PROVIDED");
  if (!data.source.auctionEvidence) warnings.push("AUCTION_EVIDENCE_NOT_PROVIDED");
  if (!data.source.receiptEvidence) warnings.push("RECEIPT_EVIDENCE_NOT_PROVIDED");
  if (data.source.auctionPolicy === "UNKNOWN") warnings.push("ASSUMED_CONTINUOUS_BARS");
  if (data.source.receiptPolicy === "RECONSTRUCTED") warnings.push("RECONSTRUCTED_RECEIPTS");
  const identities = new Set<string>();
  const sessions = data.sessions.map((entry) => {
    const identity = JSON.stringify([entry.session.symbol, entry.session.sessionDate]);
    if (identities.has(identity)) throw new Error("Duplicate PAE symbol/session identity");
    identities.add(identity);
    const bars: PaeBar[] = entry.bars.map((bar) => {
      const endTime = bar.time + (data.source.timestampConvention === "START" ? PAE_BAR_SECONDS : 0);
      const receivedTime = data.source.receiptPolicy === "RECORDED"
        ? bar.receivedTime!
        : endTime + data.source.reconstructionDelaySeconds!;
      if (!epoch.safeParse(endTime).success || !epoch.safeParse(receivedTime).success) {
        throw new Error("Invalid normalized PAE timestamp");
      }
      return {
        endTime, receivedTime, quality: bar.quality ?? "CONTINUOUS",
        open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume,
      };
    });
    const asOf = requestedAsOf ?? Math.max(entry.session.closeTime + PAE_DECISION_DELAY_SECONDS, ...bars.map((bar) => bar.receivedTime));
    // Reuse the detector's session-bound validation without evaluating or repairing the input bars.
    detectPaeBase({ mode: "IMMEDIATE", session: entry.session, bars: [], asOf });
    return {
          session: entry.session, bars, asOf, audit: auditSession(entry.session, bars, asOf),
          ...(entry.priorSessionDates === undefined ? {} : { priorSessionDates: entry.priorSessionDates }),
        };
  });
  return { schemaVersion: data.schemaVersion, source: data.source, warnings, sessions };
}
