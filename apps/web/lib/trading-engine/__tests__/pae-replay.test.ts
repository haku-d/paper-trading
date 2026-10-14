import { describe, expect, it } from "vitest";
import { replayPaeSession } from "@/lib/trading-engine/pae-replay";
import type { PaeSessionReplayInput } from "@/lib/trading-engine/pae-replay";

const start = Math.floor(Date.parse("2026-09-08T13:30:00.000Z") / 1000);

function makeInput(): PaeSessionReplayInput {
  const bars = Array.from({ length: 32 }, (_, index) => ({
    time: start + (index + 1) * 300,
    open: 100,
    high: 100.1,
    low: 99.9,
    close: 100,
    volume: 100_000,
  }));
  bars[0] = { ...bars[0], high: 102, low: 101.8, open: 101.9, close: 101.9 };
  bars[15] = { ...bars[15], high: 100, low: 98.7, open: 99, close: 98.7 };
  for (let i = 16; i <= 21; i += 1) bars[i] = { ...bars[i], high: 99.3, low: 99.1, open: 99.2, close: 99.2, volume: 500 };
  bars[22] = { ...bars[22], high: 99.25, low: 99.05, open: 99.1, close: 99.2 };
  bars[23] = { ...bars[23], open: 99.1, high: 99.15, low: 99.1, close: 99.12 };
  bars[24] = { ...bars[24], open: 99.12, high: 99.31, low: 99.1, close: 99.28 };
  return {
    symbol: "SHOP.TO",
    bars,
    sessionOpen: 100,
    priorSameSlotVolumes: {},
    initialEquity: 100_000,
    universeEligibility: { passed: true, reason: "PAE_TSX_UNIVERSE_ELIGIBLE" },
    fillModel: {
      spreadBps: 0,
      slippageBps: 0,
      latencyMs: 0,
      maxParticipationPct: 2,
      commissionPerShare: "0",
      minimumCommission: "0",
    },
  };
}

describe("PAE OHLC research replay", () => {
  it("simulates the selected PAE-R signal with fee-aware sizing and a target exit", () => {
    const result = replayPaeSession(makeInput()).find((item) => item.variant === "R/IMMEDIATE");

    expect(result).toMatchObject({
      state: "SIGNAL_SELECTED",
      executionModel: "OHLC_OPEN_PROXY",
      executionOutcome: "COMPLETED",
      exitReason: "target",
      holdingBars: 2,
    });
    expect(result?.quantity).toBeGreaterThan(0);
    expect(result?.realizedPnl).toBeGreaterThan(0);
    expect(result?.rMultiple).toBeGreaterThan(0);
  });

  it("does not let bars after the completed trade alter its replay result", () => {
    const base = makeInput();
    const expected = replayPaeSession(base).find((item) => item.variant === "R/IMMEDIATE");
    const perturbed = makeInput();
    const last = perturbed.bars.at(-1)!;
    perturbed.bars = perturbed.bars.map((bar, index) => index === perturbed.bars.length - 1
      ? { ...bar, time: last.time + 900, volume: 0 }
      : bar);

    const actual = replayPaeSession(perturbed).find((item) => item.variant === "R/IMMEDIATE");

    expect(actual).toEqual(expected);
  });

  it("rejects execution when modeled adverse entry cost exceeds the one-tick limit", () => {
    const input = makeInput();
    input.fillModel = { ...input.fillModel, spreadBps: 10, slippageBps: 10 };

    const result = replayPaeSession(input).find((item) => item.variant === "R/IMMEDIATE");

    expect(result?.executionOutcome).toBe("UNFILLED");
    expect(result?.reason).toBe("ADVERSE_ENTRY_COST_EXCEEDS_LIMIT");
  });
});
