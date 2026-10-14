import { adaptPaeHistory } from "./pae-history";
import { PaeResearchHistoryRouteSchema, type PaeResearchInput } from "./pae-research-config";

/** Shared causal preparation, with later-stage outcomes withheld before adaptation. */
export function preparePaeResearchHistory(input: PaeResearchInput) {
  const { splits } = input.manifest;
  const startDate = input.stage === "DEVELOPMENT" ? splits.developmentStart : splits.validationStart;
  const endDate = input.stage === "DEVELOPMENT" ? splits.validationStart : splits.finalStart;
  const asOf = Math.min(input.asOf, Date.parse(`${endDate}T00:00:00Z`) / 1000 - 0.001);
  let retainedBarCount = 0;
  const historyRows = input.history.sessions.filter(row => {
    const route = PaeResearchHistoryRouteSchema.safeParse(row);
    if (!route.success) throw new Error("Invalid PAE research history routing");
    if (route.data.session.sessionDate >= endDate) return false;
    if (Array.isArray(route.data.bars)) retainedBarCount += route.data.bars.length;
    if (retainedBarCount > 250000) throw new Error("PAE research history workload exceeds 250000 bars");
    return true;
  });
  const dataset = historyRows.length === 0 ? null : adaptPaeHistory({ ...input.history, sessions: historyRows }, asOf);
  const selected = (dataset?.sessions ?? []).filter(row => row.session.sessionDate >= startDate && row.session.sessionDate < endDate)
    .sort((a, b) => a.session.openTime - b.session.openTime || (a.session.symbol < b.session.symbol ? -1 : a.session.symbol > b.session.symbol ? 1 : 0));
  if (selected.length > 500) throw new Error("PAE research evaluation exceeds 500 symbol-sessions");
  return { dataset, selected, asOf };
}
