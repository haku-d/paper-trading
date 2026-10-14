import { z } from "zod";
import { PaeResearchHistoryRouteSchema, PaeResearchInputSchema } from "./pae-research-config";

const registrationSchema = z.object({ id: z.string().trim().min(1).max(200),
  registeredAt: z.number().finite().nonnegative().max(8.64e12), randomOffsetSeed: z.string().min(1).max(200),
}).strict();
export function parsePaeExperimentInput(raw: unknown) {
  const envelope = z.object({ version: z.literal("pae-experiments.v1"), baseline: z.unknown(), registration: registrationSchema }).strict().safeParse(raw);
  if (!envelope.success) throw new Error("Invalid PAE experiment input");
  const parsed = PaeResearchInputSchema.safeParse(envelope.data.baseline);
  if (!parsed.success) throw new Error("Invalid PAE experiment baseline");
  const baseline = parsed.data;
  const registration = envelope.data.registration;
  if (registration.registeredAt >= Date.parse(`${baseline.manifest.splits.developmentStart}T00:00:00Z`) / 1000) throw new Error("Experiment registration must precede development start");
  if (baseline.execution.entrySlippageTicks !== 1 || baseline.execution.exitSlippageTicks !== 1) throw new Error("Experiment baseline must use one-tick entry and exit slippage");
  const start = baseline.stage === "DEVELOPMENT" ? baseline.manifest.splits.developmentStart : baseline.manifest.splits.validationStart;
  const end = baseline.stage === "DEVELOPMENT" ? baseline.manifest.splits.validationStart : baseline.manifest.splits.finalStart;
  let count = 0;
  for (const row of baseline.history.sessions) {
    const route = PaeResearchHistoryRouteSchema.safeParse(row);
    if (!route.success) throw new Error("Invalid PAE experiment history routing");
    const date = route.data.session.sessionDate;
    if (date >= start && date < end) count++;
  }
  if (count > 200) throw new Error("Experiment evaluation exceeds 200 symbol-sessions");
  if (baseline.markets.reduce((count, market) => count + market.quotes.length, 0) > 40000) throw new Error("Experiment quote workload exceeds 40000 rows");
  return { baseline, registration };
}
export type PaeExperimentInput = ReturnType<typeof parsePaeExperimentInput>;
