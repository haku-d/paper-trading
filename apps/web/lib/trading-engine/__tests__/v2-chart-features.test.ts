import { describe, expect, it } from "vitest";
import type { Bar, Quote } from "@/lib/market-data/types";
import { calculateChartAtr14 } from "../chart-entry-volatility";
import { computeMomentumScore } from "../momentum-score";
import type { TradeCandidateSignal } from "../trade-candidate-markers";
import { buildV2ScoreInput } from "../v2-chart-features";

function bars(price = 10, atrPrice = 0.05, count = 20): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: 1_700_000_000 + index * 300,
    open: price - atrPrice / 2,
    high: price,
    low: price - atrPrice,
    close: price,
    volume: index === count - 1 ? 3000 : 1000,
  }));
}

function signal(input: Bar[], overrides: Partial<TradeCandidateSignal> = {}): TradeCandidateSignal {
  return {
    id: "momentum_breakout", direction: "in", strength: "confirmed",
    time: input.at(-1)!.time, barIndex: input.length - 1,
    confidence: 70, reasons: [], evidence: {}, ...overrides,
  };
}

// Only these quote fields are consumed by this pure builder.
function quote(price = 10, bidPrice = 9.99, askPrice = 10): Quote {
  return { price, bidPrice, askPrice } as Quote;
}

function volatility(input: ReturnType<typeof buildV2ScoreInput>) {
  return computeMomentumScore(input).factors.find((factor) => factor.name === "volatility")!;
}

function expectUnavailable(input: ReturnType<typeof buildV2ScoreInput>) {
  expect(input.atrPct).toBeNull();
  const score = computeMomentumScore(input);
  expect(score.ineligible).toBe(true);
  expect(score.ineligibleReason).toBe("ATR% unavailable or invalid (ATR14/reference price required)");
  expect(score.passesRegimeGate("SUPPORTIVE")).toBe(false);
  expect(score.passesElevatedGapGate("SUPPORTIVE")).toBe(false);
}

describe("buildV2ScoreInput: ATR percentage-point contract", () => {
  it.each([[10, 0.05], [20, 0.10]])("ATR %s price / %s range emits 0.5 percentage points", (price, atrPrice) => {
    const input = bars(price, atrPrice);
    expect(calculateChartAtr14(input)).toBeCloseTo(atrPrice, 12);
    const features = buildV2ScoreInput(signal(input), input, quote(price));
    expect(features.atrPct).toBeCloseTo(0.5, 12);
    expect(volatility(features).score).toBe(14);
    expect(volatility(features).evidence.band).toBe("0.50-0.74");
    expect(computeMomentumScore(features).ineligible).toBe(false);
  });

  it.each([0.1, 2, 100])("scaling all OHLC prices by %s preserves percentage volatility", (scale) => {
    const input = bars();
    const scaled = input.map((bar) => ({
      ...bar, open: bar.open * scale, high: bar.high * scale,
      low: bar.low * scale, close: bar.close * scale,
    }));
    const base = buildV2ScoreInput(signal(input), input, quote());
    const features = buildV2ScoreInput(signal(scaled), scaled, quote(10 * scale));
    expect(features.atrPct).toBeCloseTo(base.atrPct!, 12);
    expect(volatility(features).score).toBe(volatility(base).score);
  });

  it.each(["watch", "confirmed", "strong"] as const)("%s trigger close separates quote drift from momentum", (strength) => {
    const input = bars();
    const trigger = signal(input, { strength });
    const base = buildV2ScoreInput(trigger, input, quote());
    // Same bid/ask: changing only last trade price cannot change bar features.
    expect(buildV2ScoreInput(trigger, input, quote(100))).toEqual(base);
    expect(buildV2ScoreInput(trigger, input, quote(NaN))).toEqual(base);
    const widerSpread = buildV2ScoreInput(trigger, input, quote(100, 9.9, 10));
    expect(widerSpread.execution.spreadBps).toBeCloseTo(100);
    expect(widerSpread.atrPct).toBe(base.atrPct);
    expect(widerSpread.trend).toEqual(base.trend);
  });

  it.each(["watch", "confirmed", "strong"] as const)("%s falls back to quote price only when the trigger bar is absent", (strength) => {
    const input = bars();
    const matchingTrigger = signal(input, { strength });
    expect(buildV2ScoreInput(matchingTrigger, input, quote(20)).atrPct).toBeCloseTo(0.5);
    const missingTrigger = signal(input, { strength, time: input.at(-1)!.time + 300 });
    expect(buildV2ScoreInput(missingTrigger, input, quote(20)).atrPct).toBeCloseTo(0.25);
  });

  it.each([null, NaN, Infinity, -Infinity, 0, -10])("invalid fallback reference %s remains null", (price) => {
    const input = bars();
    const missingTrigger = signal(input, { time: input.at(-1)!.time + 300 });
    expectUnavailable(buildV2ScoreInput(missingTrigger, input, quote(price as number)));
  });

  it.each([null, NaN, Infinity, 0, -10])("invalid trigger close %s does not fall back to a valid quote", (close) => {
    const input = bars();
    input[input.length - 1] = { ...input.at(-1)!, close: close as number };
    expectUnavailable(buildV2ScoreInput(signal(input), input, quote()));
  });

  it.each([0, 14])("%s bars retain unavailable ATR rather than zero", (count) => {
    const input = bars(10, 0.05, count);
    expectUnavailable(buildV2ScoreInput(signal(bars()), input, quote()));
  });

  it.each([0, NaN, Infinity])("zero/invalid ATR range %s remains null", (range) => {
    const input = bars(10, range);
    expectUnavailable(buildV2ScoreInput(signal(input), input, quote()));
  });

  it("excludes later/future active bars from every bar-derived feature", () => {
    const input = bars();
    const trigger = signal(input);
    const base = buildV2ScoreInput(trigger, input, quote());
    const future = [
      { ...input.at(-1)!, time: trigger.time + 300, open: 90, high: 200, low: 1, close: 100, volume: 1_000_000 },
      { ...input.at(-1)!, time: trigger.time + 600, close: NaN },
    ];
    expect(buildV2ScoreInput(trigger, [...input, ...future], quote())).toEqual(base);
    // Preserve RVOL denominator semantics: latest / average including latest.
    expect(base.rvol).toBeCloseTo(3000 / ((19 * 1000 + 3000) / 20));
    expect(base.triggerCandle.volumeGreaterThanPrior).toBe(true);
  });

  it("repeated identical inputs are deterministic and do not mutate caller data", () => {
    const input = bars();
    const trigger = signal(input);
    const executableQuote = quote();
    const original = structuredClone({ input, trigger, executableQuote });
    input.forEach(Object.freeze);
    Object.freeze(input);
    Object.freeze(trigger);
    Object.freeze(executableQuote);
    const first = buildV2ScoreInput(trigger, input, executableQuote);
    expect(buildV2ScoreInput(trigger, input, executableQuote)).toEqual(first);
    expect({ input, trigger, executableQuote }).toEqual(original);
  });
});
