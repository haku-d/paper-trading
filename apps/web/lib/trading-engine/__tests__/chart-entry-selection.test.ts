import { describe, expect, it } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import { type TradeCandidateSignal } from "../trade-candidate-markers";
import { selectChartEntrySignal, type SelectChartEntrySignalOptions } from "../chart-signal-entry";

function bar(index: number): Bar {
  return { time: 1_700_000_000 + index * 120, open: 10, high: 11, low: 9, close: 10, volume: 100_000 };
}

function signal(overrides: Partial<TradeCandidateSignal> = {}): TradeCandidateSignal {
  return {
    id: "liquidity_sweep_displacement_bullish", direction: "in", time: bar(2).time, barIndex: 2,
    strength: "confirmed", confidence: 75, reasons: ["test signal"], evidence: { close: 10 },
    ...overrides,
  };
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    permutations(items.filter((_, otherIndex) => otherIndex !== index)).map((rest) => [item, ...rest]));
}

const bars = [bar(0), bar(1), bar(2)];

function expectEveryPermutation(
  signals: readonly TradeCandidateSignal[],
  expected: ReturnType<typeof selectChartEntrySignal>,
  options: SelectChartEntrySignalOptions = {},
): void {
  for (const input of permutations(signals)) {
    expect(selectChartEntrySignal(input, bars, options)).toEqual(expected);
  }
}

describe("chart entry selection: exact supplied-bar matching", () => {
  it.each([undefined, true])("requires completed bars when requireLatestBar is %s", (requireLatestBar) => {
    for (const signals of [[], [signal()], [signal({ direction: "out" })]]) {
      expect(selectChartEntrySignal(signals, [], { requireLatestBar })).toEqual({
        action: "SKIPPED", reason: "NO_COMPLETED_BAR",
      });
    }
  });

  it("retains NO_CHART_SIGNAL with supplied bars", () => {
    expect(selectChartEntrySignal([], bars)).toEqual({ action: "SKIPPED", reason: "NO_CHART_SIGNAL" });
  });

  it.each([
    { time: bar(1).time, barIndex: 2 },
    { time: bar(2).time, barIndex: 1 },
    { time: bar(2).time, barIndex: -1 },
    { time: bar(2).time, barIndex: 3 },
    { time: bar(2).time, barIndex: 1.5 },
    { time: bar(2).time, barIndex: Number.NaN },
    { time: Number.NaN, barIndex: 2 },
    { time: Number.POSITIVE_INFINITY, barIndex: 2 },
  ])("rejects incoherent metadata $time/$barIndex in both modes", (metadata) => {
    const invalid = signal(metadata);
    for (const requireLatestBar of [true, false]) {
      expect(selectChartEntrySignal([invalid], bars, { requireLatestBar })).toEqual({
        action: "SKIPPED", reason: "STALE_SIGNAL", signal: invalid,
      });
    }
  });

  it("does not let an incoherent stronger entry hide a coherent entry", () => {
    const valid = signal();
    const invalid = signal({ strength: "strong", time: bar(1).time });
    expectEveryPermutation([invalid, valid], { action: "SELECTED", signal: valid });
  });

  it("finds the latest timestamp in unsorted bars without rewriting indices or inputs", () => {
    const supplied = [bar(2), bar(0), bar(1)];
    const latest = signal({ barIndex: 0 });
    const older = signal({ time: bar(1).time, barIndex: 2, strength: "strong" });
    for (const input of permutations([latest, older])) {
      const before = [...input];
      expect(selectChartEntrySignal(input, supplied)).toEqual({ action: "SELECTED", signal: latest });
      expect(input).toEqual(before);
      expect(supplied).toEqual([bar(2), bar(0), bar(1)]);
    }
  });

  it("keeps strength, confidence and marker priority ordering within the latest bar", () => {
    const preferred = signal({ strength: "strong", confidence: 80 });
    expectEveryPermutation([
      preferred,
      signal({ strength: "confirmed", confidence: 99 }),
      signal({ strength: "strong", confidence: 70 }),
      signal({ id: "fvg_retrace_bullish", strength: "strong", confidence: 80 }),
    ], { action: "SELECTED", signal: preferred });
  });

  it("does not allow inconsistent out metadata to veto by either time or index alone", () => {
    const entry = signal();
    expectEveryPermutation([
      entry,
      signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(1).time }),
      signal({ direction: "out", id: "fvg_retrace_bearish", barIndex: 1 }),
      signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(3).time, barIndex: 3 }),
    ], { action: "SELECTED", signal: entry });
  });

  it("allows an explicit same-bar veto opt-out", () => {
    const entry = signal();
    const out = signal({ direction: "out", id: "fvg_retrace_bearish" });
    expectEveryPermutation([entry, out], { action: "SELECTED", signal: entry }, { vetoSameBarOutSignal: false });
  });
});

describe("chart entry selection: historical opt-out", () => {
  const options = { requireLatestBar: false };

  it("chooses a newer actionable entry over an older stronger entry", () => {
    const newer = signal({ time: bar(1).time, barIndex: 1 });
    const older = signal({ time: bar(0).time, barIndex: 0, strength: "strong", confidence: 99 });
    expectEveryPermutation([older, newer], { action: "SELECTED", signal: newer }, options);
    expect(selectChartEntrySignal([older, newer], bars)).toEqual({
      action: "SKIPPED", reason: "STALE_SIGNAL", signal: newer,
    });
  });

  it("filters watch and disabled signals before choosing the newest actionable entry", () => {
    const entry = signal({ time: bar(0).time, barIndex: 0 });
    expectEveryPermutation([
      entry,
      signal({ strength: "watch" }),
      signal({ id: "liquidity_sweep_fvg_bullish", strength: "strong" }),
    ], { action: "SELECTED", signal: entry }, { ...options, enabledEntrySignalIds: ["liquidity_sweep_displacement_bullish"] });
  });

  it("applies the configured strength threshold before historical ordering", () => {
    const entry = signal({ time: bar(0).time, barIndex: 0, strength: "strong" });
    expectEveryPermutation([entry, signal()], { action: "SELECTED", signal: entry }, { ...options, minStrength: "strong" });
  });

  it("still requires a supplied matching bar with latest-bar enforcement disabled", () => {
    const entry = signal();
    expect(selectChartEntrySignal([entry], [], options)).toEqual({
      action: "SKIPPED", reason: "STALE_SIGNAL", signal: entry,
    });
    expect(selectChartEntrySignal([], [], options)).toEqual({ action: "SKIPPED", reason: "NO_CHART_SIGNAL" });
  });

  it("does not let a newer watch entry conceal an exit after the selected historical entry", () => {
    const entry = signal({ time: bar(0).time, barIndex: 0 });
    const out = signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(1).time, barIndex: 1 });
    expectEveryPermutation([entry, out, signal({ strength: "watch" })], {
      action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: out,
    }, { ...options, vetoSameBarOutSignal: false });
  });
});

describe("chart entry selection: deterministic skipped representatives", () => {
  it("chooses the newest out-only representative with deterministic same-time ties", () => {
    const preferred = signal({ direction: "out", id: "fvg_retrace_bearish", confidence: 90 });
    expectEveryPermutation([
      preferred,
      signal({ direction: "out", id: "fvg_retrace_bearish", confidence: 70 }),
      signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(1).time, barIndex: 1, strength: "strong" }),
    ], { action: "SKIPPED", reason: "OUT_ONLY", signal: preferred });
  });

  it("chooses the newest stale representative rather than the oldest strongest", () => {
    const preferred = signal({ time: bar(1).time, barIndex: 1 });
    expectEveryPermutation([
      preferred,
      signal({ time: bar(0).time, barIndex: 0, strength: "strong" }),
    ], { action: "SKIPPED", reason: "STALE_SIGNAL", signal: preferred });
  });

  it("chooses disabled and watch representatives deterministically", () => {
    const disabled = signal({ id: "liquidity_sweep_fvg_bullish", confidence: 90 });
    expectEveryPermutation([disabled, signal({ id: "fvg_retrace_bullish", confidence: 70 })], {
      action: "SKIPPED", reason: "UNMAPPED_SIGNAL", signal: disabled,
    }, { enabledEntrySignalIds: ["liquidity_sweep_displacement_bullish"] });
    const watch = signal({ strength: "watch", confidence: 90 });
    expectEveryPermutation([watch, signal({ strength: "watch", confidence: 70 })], {
      action: "SKIPPED", reason: "WATCH_ONLY", signal: watch,
    });
  });

  it.each([false, true])("chooses an out-veto representative deterministically (same bar: %s)", (sameBar) => {
    const entry = signal({ time: bar(sameBar ? 2 : 0).time, barIndex: sameBar ? 2 : 0 });
    const preferred = signal({ direction: "out", id: "fvg_retrace_bearish", confidence: 90 });
    expectEveryPermutation([
      entry, preferred,
      signal({ direction: "out", id: "fvg_retrace_bearish", confidence: 70 }),
    ], { action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: preferred });
  });

  it("breaks otherwise identical signal ties using their diagnostic payload", () => {
    const preferred = signal({ strength: "watch", reasons: ["a"] });
    expectEveryPermutation([preferred, signal({ strength: "watch", reasons: ["z"] })], {
      action: "SKIPPED", reason: "WATCH_ONLY", signal: preferred,
    });
    const out = signal({ direction: "out", id: "fvg_retrace_bearish", evidence: { close: 10 } });
    expectEveryPermutation([out, signal({ direction: "out", id: "fvg_retrace_bearish", evidence: { close: 11 } })], {
      action: "SKIPPED", reason: "OUT_ONLY", signal: out,
    });
  });
});

describe("chart entry selection: future out-signal recency window", () => {
  const historicalOptions = { requireLatestBar: false };

  it("vetoes an out-signal one bar after the reference by default", () => {
    const entry = signal({ time: bar(0).time, barIndex: 0 });
    const out = signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(1).time, barIndex: 1 });
    expect(selectChartEntrySignal([entry, out], bars)).toEqual({
      action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: out,
    });
  });

  it("vetoes an out-signal multiple bars after the reference by default", () => {
    const entry = signal({ time: bar(0).time, barIndex: 0 });
    const out = signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(2).time, barIndex: 2 });
    expect(selectChartEntrySignal([entry, out], bars)).toEqual({
      action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: out,
    });
  });

  it("allows entry when the future out-signal is beyond the ahead-window", () => {
    const entry = signal({ time: bar(0).time, barIndex: 0 });
    const out = signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(2).time, barIndex: 2 });
    expectEveryPermutation([entry, out], { action: "SELECTED", signal: entry }, { ...historicalOptions, vetoOutSignalBarsAhead: 1 });
  });

  it("treats vetoOutSignalBarsAhead=0 as future-bar disabled but same-bar still vetoed by default", () => {
    const entry = signal();
    const out = signal({ direction: "out", id: "fvg_retrace_bearish" });
    // Same-bar veto is still controlled by vetoSameBarOutSignal (default true) → veto.
    expect(selectChartEntrySignal([entry, out], bars, { ...historicalOptions, vetoOutSignalBarsAhead: 0 })).toEqual({
      action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: out,
    });
    // Disabling the same-bar veto lets the same-bar out-signal through.
    expectEveryPermutation([entry, out], { action: "SELECTED", signal: entry }, {
      ...historicalOptions,
      vetoOutSignalBarsAhead: 0,
      vetoSameBarOutSignal: false,
    });
  });

  it("does not let past-bar out-signals veto even with a small ahead-window", () => {
    const entry = signal({ time: bar(2).time, barIndex: 2 });
    const past = signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(0).time, barIndex: 0 });
    expectEveryPermutation([entry, past], { action: "SELECTED", signal: entry }, { ...historicalOptions, vetoOutSignalBarsAhead: 0 });
  });
});
