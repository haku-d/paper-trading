import { z } from "zod";
import { PaeResearchInputSchema, type PaeResearchInput } from "./pae-research-config";
import type { PaePortfolioSettlement } from "./pae-portfolio-contracts";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$(?![\s\S])/).pipe(z.string().refine(value => {
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}));
export const PaePortfolioSettlementSchema = z.object({
  mode: z.enum(["IMMEDIATE_REUSE", "DECLARED_RELEASES"]),
  releases: z.array(z.object({ saleSessionDate: date, availableTime: z.number().finite().nonnegative().max(8.64e12) }).strict()).max(1000),
}).strict().superRefine((value, ctx) => {
  if (value.mode === "IMMEDIATE_REUSE" && value.releases.length > 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Immediate reuse cannot declare deferred releases" });
  if (new Set(value.releases.map(release => release.saleSessionDate)).size !== value.releases.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate settlement date" });
}) satisfies z.ZodType<PaePortfolioSettlement>;
export type PaePortfolioInput = Omit<PaeResearchInput, "version"> & { version: "pae-portfolio.v1"; settlement: PaePortfolioSettlement };
export function parsePaePortfolioInput(raw: unknown): PaePortfolioInput {
  const envelope = z.object({ version: z.literal("pae-portfolio.v1"), settlement: PaePortfolioSettlementSchema }).passthrough().safeParse(raw);
  if (!envelope.success) throw new Error("Invalid PAE portfolio input");
  const { settlement, ...rest } = envelope.data;
  const research = PaeResearchInputSchema.safeParse({ ...rest, version: "pae-research.v1" });
  if (!research.success) throw new Error("Invalid PAE portfolio input");
  return { ...research.data, version: "pae-portfolio.v1", settlement };
}
