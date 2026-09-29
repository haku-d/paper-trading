import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE } from "../trading-profile";
import {
  CHART_SIGNAL_REPLAY_DAILY_RANGE,
  CHART_SIGNAL_REPLAY_INTRADAY_RANGE,
  CHART_SIGNAL_REPLAY_INTERVAL,
  buildChartSignalDayReplay,
  formatChartSignalReplayJson,
  parseChartSignalReplayCliArgs,
  formatChartSignalReplayPretty,
  runChartSignalReplayFromCli,
} from "../chart-signal-day-replay";
import { type TradeCandidateSignal } from "../trade-candidate-markers";

const sessionOpenSeconds = Date.parse("2026-09-15T13:30:00.000Z") / 1000;

function bar(index: number, overrides: Partial<Bar> = {}): Bar {
  const close = 10 + index * 0.02;
  return {
    time: sessionOpenSeconds + index * 120,
    open: close - 0.03,
    high: close + 0.05,
    low: close - 0.08,
    close,
    volume: 150_000,
    ...overrides,
  };
}

function bars(count: number): Bar[] {
  return Array.from({ length: count }, (_, index) => bar(index));
}

function dailyBars(count = 30): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: sessionOpenSeconds - (count - index) * 86_400,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume: 1_000_000,
  }));
}

function signalForLatest(inputBars: Bar[]): TradeCandidateSignal {
  const latest = inputBars.at(-1);
  if (!latest) throw new Error("missing latest bar");
  return {
    id: "momentum_breakout",
    direction: "in",
    time: latest.time,
    barIndex: inputBars.length - 1,
    strength: "strong",
    confidence: 85,
    reasons: ["Replay momentum breakout"],
    evidence: { close: latest.close, low: latest.close - 0.35 },
  };
}

describe("parseChartSignalReplayCliArgs", () => {
  it("parses canonical chart-signal replay args", () => {
    const parsed = parseChartSignalReplayCliArgs([
      "--profile=DEFAULT",
      "--symbol=SHOP.TO",
      "--date=2026-09-15",
      "--balance=100000",
      "--json",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: {
        profile: "DEFAULT",
        symbol: "SHOP.TO",
        date: "2026-09-15",
        balance: 100000,
        json: true,
      },
    });
  });

  it("reports help and invalid arguments", () => {
    expect(parseChartSignalReplayCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--date=2026-09-15"]).kind).toBe("error");
  });
});

describe("buildChartSignalDayReplay", () => {
  it("uses direct chart signals to create a replay trade without rules analysis", () => {
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: bars(36),
      dailyBars: dailyBars(),
      startedAt: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect(result.run.mode).toBe("chart-signal");
    expect(result.run.interval).toBe("2m");
    expect(result.summary.trades).toBeGreaterThan(0);
    expect(result.timeline.some((row) => row.decision === "ENTER")).toBe(true);
    expect(result.timeline.find((row) => row.decision === "ENTER")?.signal).toMatchObject({
      id: "momentum_breakout",
      direction: "in",
    });
    expect(result.timeline.find((row) => row.decision === "ENTER")?.allocationPreview).toMatchObject({
      outcome: "APPROVED",
      buyingPowerRequired: expect.any(String),
    });
    expect(formatChartSignalReplayJson(result)).toContain('"mode": "chart-signal"');
    expect(formatChartSignalReplayPretty(result)).toContain("2026-09-15 09:30:00 EDT");
    expect(formatChartSignalReplayPretty(result)).not.toContain("2026-09-15T13:30:00");
  });
});

describe("runChartSignalReplayFromCli", () => {
  it("fetches 2m and daily bars with the autonomous chart-signal ranges", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: "shop.to",
      date: "2026-09-15",
      balance: 100000,
      json: true,
      help: false,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect("outcome" in result).toBe(false);
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", "1d", CHART_SIGNAL_REPLAY_DAILY_RANGE);
  });

  it("returns an error instead of silently falling back when a profile file is invalid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chart-signal-profile-"));
    try {
      const profilePath = join(dir, "invalid-profile.json");
      writeFileSync(profilePath, JSON.stringify({
        profile: {
          ...DEFAULT_TRADING_PROFILE,
          risk: {
            ...DEFAULT_TRADING_PROFILE.risk,
            riskPerTradePct: 2,
            maxOpenRiskPct: 1.5,
          },
        },
      }));

      const result = await runChartSignalReplayFromCli({
        profile: profilePath,
        symbol: "SHOP.TO",
        date: "2026-09-15",
        balance: 100000,
        json: true,
        help: false,
      }, {
        marketDataService: { getBars: vi.fn() },
      });

      expect(result).toMatchObject({ outcome: "ERROR" });
      if (!("outcome" in result)) return;
      expect(result.message).toContain("riskPerTradePct");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
