export const MOMENTUM_EXPECTANCY_MIN_SAMPLES = 30;

const LANE_PRIORITY = { MAIN: 0, TEST: 1 } as const;
const PATTERN_PRIORITY = [
  "liquidity_sweep_fvg_bullish",
  "liquidity_sweep_displacement_bullish",
  "fvg_retrace_bullish",
  "liquidity_sweep_bullish",
] as const;

export type MomentumSignalCandidate = {
  symbol: string;
  signalId: string;
  lane: "MAIN" | "TEST";
  volumeSurge: number | null;
  /** Must be sourced from a verified intraday session-gain field. */
  sessionGainPercent: number | null;
  expectancyR?: number | null;
  expectancySampleCount?: number | null;
  signalTime?: number;
};

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function patternPriority(signalId: string): number {
  const index = PATTERN_PRIORITY.indexOf(signalId as (typeof PATTERN_PRIORITY)[number]);
  return index < 0 ? PATTERN_PRIORITY.length : index;
}

function expectancyIsEstablished(candidate: MomentumSignalCandidate): boolean {
  return finite(candidate.expectancyR)
    && finite(candidate.expectancySampleCount)
    && candidate.expectancySampleCount >= MOMENTUM_EXPECTANCY_MIN_SAMPLES;
}

function descendingNullable(left: number | null, right: number | null): number {
  if (left === null) return right === null ? 0 : 1;
  if (right === null) return -1;
  return right - left;
}

export function rankMomentumSignals<T extends MomentumSignalCandidate>(candidates: readonly T[]): T[] {
  const laneHasCompleteExpectancy = new Map<"MAIN" | "TEST", boolean>();
  for (const lane of ["MAIN", "TEST"] as const) {
    const laneCandidates = candidates.filter((candidate) => candidate.lane === lane);
    laneHasCompleteExpectancy.set(
      lane,
      laneCandidates.length > 0 && laneCandidates.every(expectancyIsEstablished),
    );
  }

  return [...candidates].sort((left, right) => {
    const lane = LANE_PRIORITY[left.lane] - LANE_PRIORITY[right.lane];
    if (lane !== 0) return lane;

    if (laneHasCompleteExpectancy.get(left.lane)) {
      const expectancy = (right.expectancyR as number) - (left.expectancyR as number);
      if (expectancy !== 0) return expectancy;
    }

    const pattern = patternPriority(left.signalId) - patternPriority(right.signalId);
    if (pattern !== 0) return pattern;

    const volumeSurge = descendingNullable(left.volumeSurge, right.volumeSurge);
    if (volumeSurge !== 0) return volumeSurge;

    const sessionGain = descendingNullable(left.sessionGainPercent, right.sessionGainPercent);
    if (sessionGain !== 0) return sessionGain;

    return left.symbol.localeCompare(right.symbol)
      || left.signalId.localeCompare(right.signalId)
      || descendingNullable(left.signalTime ?? null, right.signalTime ?? null);
  });
}
