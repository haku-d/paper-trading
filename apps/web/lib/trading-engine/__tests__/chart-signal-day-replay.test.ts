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
  getChartSignalReplayDates,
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
        symbol: ["SHOP.TO"],
        date: "2026-09-15",
        balance: 100000,
        json: true,
      },
    });
  });

  it("parses comma-separated and repeated symbols", () => {
    const parsed = parseChartSignalReplayCliArgs([
      "--profile=DEFAULT",
      "--symbol=shop.to, bb.to",
      "--symbol=SHOP.TO",
      "--symbol=RY.TO",
      "--date=2026-09-15",
      "--balance=100000",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: { symbol: ["SHOP.TO", "BB.TO", "RY.TO"] },
    });
  });

  it("parses inclusive date ranges", () => {
    const parsed = parseChartSignalReplayCliArgs([
      "--profile=DEFAULT",
      "--symbol=SHOP.TO",
      "--dateFrom=2026-09-15",
      "--dateTo=2026-09-17",
      "--balance=100000",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: { dateFrom: "2026-09-15", dateTo: "2026-09-17" },
    });
    if (parsed.kind !== "args") return;
    expect(getChartSignalReplayDates(parsed.args)).toEqual(["2026-09-15", "2026-09-16", "2026-09-17"]);
  });

  it("reports help and invalid arguments", () => {
    expect(parseChartSignalReplayCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--date=2026-09-15"]).kind).toBe("error");
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--date=2026-09-15", "--dateFrom=2026-09-15", "--dateTo=2026-09-16", "--balance=100000"]).kind).toBe("error");
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--dateFrom=2026-09-17", "--dateTo=2026-09-15", "--balance=100000"]).kind).toBe("error");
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
    expect(result.run.interval).toBe(CHART_SIGNAL_REPLAY_INTERVAL);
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

  it("uses the full-session chart signal stream instead of prefix-only signals", () => {
    const inputBars = bars(36);
    const detectSignals = vi.fn((candidateBars: Bar[]) => {
      const latest = candidateBars.at(-1);
      if (!latest) return [];
      if (candidateBars.length === inputBars.length) return [signalForLatest(candidateBars)];
      return [{ ...signalForLatest(candidateBars), time: latest.time, barIndex: candidateBars.length - 1 }];
    });

    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: inputBars,
      dailyBars: dailyBars(),
      startedAt: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect(detectSignals).toHaveBeenCalledTimes(1);
    expect(result.timeline.find((row) => row.decision === "ENTER")?.index).toBe(35);
  });


  it("widens evidence stops to the profile minimum ATR distance", () => {
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [{
      ...signalForLatest(inputBars),
      evidence: { low: inputBars.at(-1)!.close - 0.01 },
    }] : []);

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

    const entry = result.timeline.find((row) => row.decision === "ENTER")?.trade;
    expect(entry).toBeTruthy();
    if (!entry) return;
    expect(Number(entry.entryPrice) - Number(entry.stopPrice)).toBeGreaterThan(0.05);
  });
});

describe("runChartSignalReplayFromCli", () => {
  it("fetches entry-interval replay bars with a recent-session range and daily liquidity bars", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: ["SHOP.TO"],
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

  it("returns a batch result for multiple symbols", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: ["SHOP.TO", "BB.TO"],
      date: "2026-09-15",
      balance: 100000,
      json: false,
      help: false,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect("outcome" in result).toBe(false);
    if ("outcome" in result) return;
    expect(result.run.mode).toBe("chart-signal-batch");
    if (!("results" in result)) return;
    expect(result.run.symbols).toEqual(["SHOP.TO", "BB.TO"]);
    expect(result.results.map((item) => item.run.symbol)).toEqual(["SHOP.TO", "BB.TO"]);
    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({ symbols: 2, succeeded: 2, failed: 0 });
    const expectedAccountEndingEquity = 100000 + Number(result.summary.realizedPnl) + Number(result.summary.unrealizedPnl);
    expect(Number(result.summary.endingEquity)).toBeCloseTo(expectedAccountEndingEquity, 4);
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
    expect(getBars).toHaveBeenCalledWith("BB.TO", CHART_SIGNAL_REPLAY_INTERVAL, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
    const pretty = formatChartSignalReplayPretty(result);
    expect(pretty).toContain("Chart-signal day replay batch");
    expect(pretty).toContain("Initial equity: $100000.0000");
    expect(pretty).not.toContain("per symbol");
    expect(pretty).toContain("Symbol summary");
    expect(pretty).toContain("Standalone ending");
    expect(pretty).toContain("Trades (2)");
    expect(pretty).toContain("SHOP.TO entry=");
    expect(pretty).toContain("BB.TO entry=");
    expect(pretty).not.toContain("Timeline");
  });

  it("returns a grouped date-range result and carries ending equity forward", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const getBarsForPeriod = vi.fn(async (_symbol: string, _interval: string, period1: number) => ({
      bars: bars(36).map((item) => ({ ...item, time: item.time + (period1 - sessionOpenSeconds + 13.5 * 60 * 60) })),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: ["SHOP.TO"],
      dateFrom: "2026-09-15",
      dateTo: "2026-09-16",
      balance: 100000,
      json: false,
      help: false,
    }, {
      marketDataService: { getBars, getBarsForPeriod },
      now: new Date("2026-09-17T00:00:00.000Z"),
      detectSignals,
    });

    expect("outcome" in result).toBe(false);
    if ("outcome" in result) return;
    expect(result.run.mode).toBe("chart-signal-date-range");
    if (!("days" in result)) return;
    expect(result.run.dates).toEqual(["2026-09-15", "2026-09-16"]);
    expect(getBarsForPeriod).toHaveBeenCalledTimes(2);
    expect(getBarsForPeriod).toHaveBeenNthCalledWith(1, "SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, 1789430400, 1789516800);
    expect(getBarsForPeriod).toHaveBeenNthCalledWith(2, "SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, 1789516800, 1789603200);
    expect(result.days).toHaveLength(2);
    expect(result.days[1].initialBalance).toBe(result.days[0].endingEquity);
    expect(result.summary.endingEquity).toBe(result.days[1].endingEquity);
    const pretty = formatChartSignalReplayPretty(result);
    expect(pretty).toContain("Chart-signal day replay range");
    expect(pretty).toContain("Date summary");
    expect(pretty).toContain("Date 2026-09-15");
    expect(pretty).toContain("Date 2026-09-16");
    expect(pretty).not.toContain("Timeline");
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
        symbol: ["SHOP.TO"],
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
