import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { PaeEntryConfigSchema } from "./pae-entry-config";
import { PaeFeeScheduleSchema } from "./pae-fees";
import { PaeExecutionInputSchema } from "./pae-execution";

const D = Decimal.clone({ precision: 128 });
const label = z.string().trim().min(1).max(200);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const epoch = z.number().finite().nonnegative().max(8.64e12);
const money = z.string().regex(/^[0-9]{1,18}(?:\.[0-9]{1,12})?(?![\s\S])/)
  .pipe(z.string().refine(value => new D(value).gt(0), "Initial cash must be positive"));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).pipe(z.string().refine(value => {
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}, "Invalid calendar date"));
const addMonths = (value: string, months: number) => {
  const time = new Date(`${value}T00:00:00Z`);
  time.setUTCMonth(time.getUTCMonth() + months);
  return time.toISOString().slice(0, 10);
};
const splits = z.object({ developmentStart: date, validationStart: date, finalStart: date, finalEndExclusive: date,
  durationExceptionId: label.optional(),
}).strict().superRefine((value, ctx) => {
  const dates = [value.developmentStart, value.validationStart, value.finalStart, value.finalEndExclusive];
  if (dates.some(d => !date.safeParse(d).success)) return;
  if (dates.some((d, index) => index > 0 && d <= dates[index - 1])) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Split boundaries must be strictly ascending" });
  if (!value.durationExceptionId && (value.validationStart !== addMonths(value.developmentStart, 12) ||
    value.finalStart !== addMonths(value.validationStart, 6) || value.finalEndExclusive !== addMonths(value.finalStart, 6))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Nonstandard split durations require advance-registration evidence" });
  }
});

export const PaeResearchInputSchema = z.object({
  version: z.literal("pae-research.v1"), stage: z.enum(["DEVELOPMENT", "VALIDATION"]),
  candidate: z.object({ mode: z.enum(["IMMEDIATE", "DELAYED"]), variant: z.enum(["PAE-R", "PAE-B"]) }).strict(),
  initialCash: money, accountId: label, asOf: epoch,
  manifest: z.object({ registrationId: label, registeredAt: epoch, codeSha256: hash, specSha256: hash,
    calendarVersion: label, universeVersion: label, corporateActionsVersion: label, quoteSource: label,
    latencyEvidence: z.enum(["ASSUMED", "MEASURED"]), splits,
  }).strict().superRefine((value, ctx) => {
    if (date.safeParse(value.splits.developmentStart).success && value.registeredAt >= Date.parse(`${value.splits.developmentStart}T00:00:00Z`) / 1000) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Registration must precede development start" });
    }
  }),
  // Only session-date routing is inspected for withheld stages; their outcomes are never adapted.
  history: z.object({ schemaVersion: z.literal("pae-history.v1"), source: z.unknown(), sessions: z.array(z.unknown()).min(1).max(5000) }).strict(),
  config: z.object({ fees: PaeFeeScheduleSchema, policy: PaeEntryConfigSchema.shape.policy }).strict(),
  execution: PaeExecutionInputSchema.shape.options,
  markets: z.array(z.object({ symbol: label, sessionDate: date, tickRule: PaeEntryConfigSchema.shape.tickRule,
    quotes: z.array(z.unknown()).max(10000),
  }).strict()).max(500),
}).strict().superRefine((value, ctx) => {
  const seen = new Set<string>();
  for (const market of value.markets) {
    const identity = JSON.stringify([market.symbol, market.sessionDate]);
    if (seen.has(identity)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate quote-stream identity" });
    seen.add(identity);
  }
  if (value.markets.reduce((count, market) => count + market.quotes.length, 0) > 200000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Research quote workload exceeds 200000 rows" });
  }
});
export type PaeResearchInput = z.infer<typeof PaeResearchInputSchema>;
export const PaeResearchHistoryRouteSchema = z.object({ session: z.object({ sessionDate: date }) }).passthrough();
