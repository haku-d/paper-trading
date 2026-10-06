import { EventEmitter } from "node:events";
import { Writable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mocks (hoisted) ───────────────────────────────────────────────────────

vi.mock("@/lib/db", () => ({
  prisma: {
    engineJournalEntry: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    rejectedTrigger: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    tradePlanRecord: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    engineKillSwitch: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    tradeEpisode: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/worker/env", () => ({
  loadWorkerEnv: vi.fn(),
}));

vi.mock("@/worker/watchlist-scanner", () => ({
  runWatchlistScannerTick: vi.fn(),
}));

vi.mock("@/lib/trading-engine/watchlist-symbols", () => ({
  getCurrentUserWatchlistSymbols: vi.fn(),
}));

vi.mock("@/lib/trading-engine/market-active-symbols", () => ({
  getProfileActivityScannerItems: vi.fn(),
}));

vi.mock("@/lib/trading-engine/v2-dispatcher", () => ({
  runAutonomousChartSignalDispatcher: vi.fn(),
}));

vi.mock("@/lib/trading-engine/autonomous-chart-signal-runner", () => ({
  runAutonomousChartSignalForSymbol: vi.fn(),
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalUniverseScanned: vi.fn(),
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: vi.fn(),
}));

vi.mock("@/lib/trading-engine/daily-loss-monitor", () => ({
  monitorAccountDailyLoss: vi.fn(),
}));

vi.mock("@/lib/trading-engine/consecutive-loss-monitor", () => ({
  monitorAccountConsecutiveLosses: vi.fn(),
}));

vi.mock("@/lib/trading-engine/today-trades", () => ({
  listTodayEngineTrades: vi.fn(),
}));

// ─── Imports (post-mock) ────────────────────────────────────────────────────

import { prisma } from "@/lib/db";
import { runWatchlistScannerTick } from "@/worker/watchlist-scanner";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runAutonomousChartSignalDispatcher } from "@/lib/trading-engine/v2-dispatcher";
import { runAutonomousChartSignalForSymbol } from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { getOrCreateActiveTradingProfile } from "@/lib/trading-engine/trading-profile-repository";
import { monitorAccountDailyLoss } from "@/lib/trading-engine/daily-loss-monitor";
import { monitorAccountConsecutiveLosses } from "@/lib/trading-engine/consecutive-loss-monitor";
import { listTodayEngineTrades } from "@/lib/trading-engine/today-trades";

import {
  Dashboard,
  TerminalRenderer,
  TerminalInput,
  commandHandlers,
  parseCliArgs,
  type DashboardConfig,
  type JournalEventView,
  type ScanTickResult,
} from "../runner-cli";

// ─── Test stream helpers ───────────────────────────────────────────────────

class FakeWritable extends Writable {
  public chunks: string[] = [];
  override _write(chunk: Buffer | string, _encoding: string, callback: () => void): void {
    this.chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    callback();
  }
  text(): string {
    return this.chunks.join("");
  }
  clear(): void {
    this.chunks = [];
  }
}

class FakeReadable extends EventEmitter {
  public isTTY = true;
  public setRawMode = vi.fn();
  public rawMode = false;
  public encoding: BufferEncoding | null = null;
  public setEncoding = vi.fn((enc: BufferEncoding) => {
    this.encoding = enc;
  });
  resume = vi.fn();
  pause = vi.fn();
  emitData(value: string): void {
    this.emit("data", value);
  }
}

// ─── Mocks reference ───────────────────────────────────────────────────────

const prismaMock = vi.mocked(prisma);
const runWatchlistScannerTickMock = vi.mocked(runWatchlistScannerTick);
const getWatchlistSymbolsMock = vi.mocked(getCurrentUserWatchlistSymbols);
const runDispatcherMock = vi.mocked(runAutonomousChartSignalDispatcher);
const runV1Mock = vi.mocked(runAutonomousChartSignalForSymbol);
const getProfileMock = vi.mocked(getOrCreateActiveTradingProfile);
const dailyLossMock = vi.mocked(monitorAccountDailyLoss);
const consecutiveLossMock = vi.mocked(monitorAccountConsecutiveLosses);
const todayTradesMock = vi.mocked(listTodayEngineTrades);

const FIXED_CONFIG: DashboardConfig = {
  userId: "user-1",
  accountId: "acct-1",
  intervalMs: 5_000,
  symbolLimit: 5,
  useV2Strategy: false,
  noRunner: true, // disable auto-run in tests
};

function makeDashboard(opts: { stdoutIsTTY?: boolean } = {}): {
  dashboard: Dashboard;
  stdout: FakeWritable;
  stdin: FakeReadable;
} {
  const stdout = new FakeWritable();
  // FakeWritable.isTTY is on the prototype; cast so renderer's `stdout.isTTY`
  // check sees the right value.
  (stdout as unknown as { isTTY: boolean }).isTTY = opts.stdoutIsTTY ?? false;
  const stdin = new FakeReadable();
  const renderer = new TerminalRenderer(stdout as unknown as NodeJS.WriteStream);
  const input = new TerminalInput(stdin as unknown as NodeJS.ReadStream);
  const dashboard = new Dashboard({
    renderer,
    input,
    stdout: stdout as unknown as NodeJS.WriteStream,
    config: FIXED_CONFIG,
  });
  return { dashboard, stdout, stdin };
}

// ─── Reset hooks ────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.engineJournalEntry.findMany.mockResolvedValue([]);
  prismaMock.engineJournalEntry.count.mockResolvedValue(0);
  prismaMock.rejectedTrigger.findMany.mockResolvedValue([]);
  prismaMock.tradePlanRecord.findFirst.mockResolvedValue(null);
  prismaMock.engineKillSwitch.findMany.mockResolvedValue([]);
  prismaMock.tradeEpisode.findMany.mockResolvedValue([]);
  getProfileMock.mockResolvedValue({
    profile: {
      id: "prof-1",
      userId: "user-1",
      accountId: "acct-1",
      name: "DEFAULT_TSX_INTRADAY",
      activeVersionId: "ver-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    activeVersion: {
      id: "ver-1",
      profileId: "prof-1",
      version: 1,
      status: "ACTIVE",
      schemaVersion: "trading-profile.v1",
      config: {},
      createdBy: null,
      activatedAt: new Date(),
      archivedAt: null,
      createdAt: new Date(),
    },
    snapshot: { schemaVersion: "trading-profile.v1" } as never,
  });
  dailyLossMock.mockResolvedValue({
    outcome: "OK",
    accountId: "acct-1",
    baselineEquity: "100000",
    currentEquity: "100000",
    lossAmount: "0",
    lossPercent: 0,
    thresholdPercent: 2,
  });
  consecutiveLossMock.mockResolvedValue({
    outcome: "OK",
    accountId: "acct-1",
    consecutiveLosses: 0,
    threshold: 3,
  });
  todayTradesMock.mockResolvedValue({
    trades: [],
    summary: { total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0" },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── parseCliArgs ──────────────────────────────────────────────────────────

describe("parseCliArgs", () => {
  it("returns defaults when no arguments are provided", () => {
    expect(parseCliArgs([])).toEqual({
      userId: null,
      accountId: null,
      intervalMs: 5_000,
      symbolLimit: 10,
      useV2Strategy: false,
      noRunner: false,
    });
  });

  it("parses positional userId and accountId", () => {
    expect(parseCliArgs(["user-1", "acct-1"])).toMatchObject({
      userId: "user-1",
      accountId: "acct-1",
    });
  });

  it("parses --v2 and --no-runner flags", () => {
    expect(parseCliArgs(["--v2", "--no-runner"]).useV2Strategy).toBe(true);
    expect(parseCliArgs(["--v2", "--no-runner"]).noRunner).toBe(true);
  });

  it("parses --interval and --symbols as numbers", () => {
    const cfg = parseCliArgs(["--interval=2500", "--symbols=20"]);
    expect(cfg.intervalMs).toBe(2_500);
    expect(cfg.symbolLimit).toBe(20);
  });

  it("parses --user-id and --account-id flags", () => {
    const cfg = parseCliArgs(["--user-id=u2", "--account-id=a2"]);
    expect(cfg.userId).toBe("u2");
    expect(cfg.accountId).toBe("a2");
  });

  it("falls back to positional when --user-id flag is absent", () => {
    const cfg = parseCliArgs(["positional-user", "positional-acct"]);
    expect(cfg.userId).toBe("positional-user");
    expect(cfg.accountId).toBe("positional-acct");
  });
});

// ─── TerminalRenderer ─────────────────────────────────────────────────────

describe("TerminalRenderer", () => {
  it("writes the alternate-screen on and off sequences", () => {
    const stdout = new FakeWritable();
    (stdout as unknown as { isTTY: boolean }).isTTY = true;
    const r = new TerminalRenderer(stdout as unknown as NodeJS.WriteStream);
    r.enterAlternateScreen();
    r.exitAlternateScreen();
    const text = stdout.text();
    expect(text).toContain("\x1b[?1049h");
    expect(text).toContain("\x1b[?25l");
    expect(text).toContain("\x1b[?1049l");
    expect(text).toContain("\x1b[?25h");
  });

  it("drawPanel emits border characters and content lines", () => {
    const stdout = new FakeWritable();
    const panel = new TerminalRenderer(stdout as unknown as NodeJS.WriteStream);
    panel.drawPanel(1, 1, 5, 20, "Title", ["line1", "line2"]);
    const text = stdout.text();
    expect(text).toContain("┌");
    expect(text).toContain("┐");
    expect(text).toContain("└");
    expect(text).toContain("Title");
    expect(text).toContain("line1");
    expect(text).toContain("line2");
  });

  it("clear writes a clear-screen escape sequence", () => {
    const stdout = new FakeWritable();
    new TerminalRenderer(stdout as unknown as NodeJS.WriteStream).clear();
    expect(stdout.text()).toContain("\x1b[2J");
  });
});

// ─── TerminalInput ─────────────────────────────────────────────────────────

describe("TerminalInput", () => {
  it("emits ctrl-c for ETX", () => {
    const stdin = new FakeReadable();
    const input = new TerminalInput(stdin as unknown as NodeJS.ReadStream);
    const events: string[] = [];
    input.on("ctrl-c", () => events.push("ctrl-c"));
    input.on("enter", () => events.push("enter"));
    input.on("char", (ch: string) => events.push(`char:${ch}`));
    stdin.emitData("\u0003");
    expect(events).toEqual(["ctrl-c"]);
  });

  it("emits char events for printable input", () => {
    const stdin = new FakeReadable();
    const input = new TerminalInput(stdin as unknown as NodeJS.ReadStream);
    const chars: string[] = [];
    input.on("char", (ch: string) => chars.push(ch));
    stdin.emitData("abc");
    expect(chars).toEqual(["a", "b", "c"]);
  });

  it("emits enter for CR/LF", () => {
    const stdin = new FakeReadable();
    const input = new TerminalInput(stdin as unknown as NodeJS.ReadStream);
    const events: string[] = [];
    input.on("enter", () => events.push("enter"));
    input.on("char", (ch: string) => events.push(`char:${JSON.stringify(ch)}`));
    stdin.emitData("\r");
    stdin.emitData("\n");
    expect(events).toEqual(["enter", "enter"]);
  });

  it("emits backspace for DEL and BS", () => {
    const stdin = new FakeReadable();
    const input = new TerminalInput(stdin as unknown as NodeJS.ReadStream);
    const events: string[] = [];
    input.on("backspace", () => events.push("backspace"));
    stdin.emitData("\u007f");
    stdin.emitData("\b");
    expect(events).toEqual(["backspace", "backspace"]);
  });

  it("is non-interactive when stdin is not a TTY", () => {
    const stdin = new FakeReadable();
    (stdin as unknown as { isTTY: boolean }).isTTY = false;
    const input = new TerminalInput(stdin as unknown as NodeJS.ReadStream);
    expect(input.isInteractive()).toBe(false);
  });
});

// ─── Dashboard: buffers and counters ───────────────────────────────────────

describe("Dashboard buffers", () => {
  it("pushScanResult prepends and caps at the buffer limit", () => {
    const { dashboard } = makeDashboard();
    const state = dashboard.getState();
    for (let i = 0; i < 1_005; i += 1) {
      dashboard.pushScanResult({
        symbol: `S${i}`,
        outcome: "NO_SIGNAL",
        occurredAt: new Date(),
      } as ScanTickResult);
    }
    expect(state.scanBuffer.length).toBeLessThanOrEqual(1_000);
    expect(state.scanBuffer[0].symbol).toBe("S1004");
  });

  it("pushJournalEvent prepends and increments totalJournals", () => {
    const { dashboard } = makeDashboard();
    const state = dashboard.getState();
    const event: JournalEventView = {
      id: "j-1",
      occurredAt: new Date(),
      eventType: "TRADE_PLANNED",
      symbol: "BTE.TO",
      detail: "",
    };
    dashboard.pushJournalEvent(event);
    expect(state.journalBuffer[0]).toEqual(event);
    expect(state.totalJournals).toBe(1);
  });

  it("runScanTick records the per-symbol outcome from the dispatcher", async () => {
    getWatchlistSymbolsMock.mockResolvedValue(["BTE.TO"]);
    runDispatcherMock.mockResolvedValue({
      outcome: "ENTRY_CREATED",
      symbol: "BTE.TO",
      signal: { id: "breakout" },
      lifecycle: { tradeId: "trade-1" },
    });
    runV1Mock.mockResolvedValue({
      outcome: "ENTRY_CREATED",
      symbol: "BTE.TO",
      signal: { id: "breakout" },
      lifecycle: { tradeId: "trade-1" },
    });
    const { dashboard } = makeDashboard();
    await dashboard.runScanTick();
    const state = dashboard.getState();
    expect(state.totalScans).toBe(1);
    expect(state.totalEntries).toBe(1);
    expect(state.scanBuffer[0].outcome).toBe("ENTRY_CREATED");
  });

  it("routes --useV2 to the dispatcher when configured", async () => {
    getWatchlistSymbolsMock.mockResolvedValue(["BTE.TO"]);
    runDispatcherMock.mockResolvedValue({
      outcome: "QUALITY_REJECTED",
      symbol: "BTE.TO",
      signal: { id: "breakout" },
      reasons: ["SCORE_BELOW_THRESHOLD"],
    });
    const { dashboard } = makeDashboard();
    dashboard.applyConfigOverrides({ useV2Strategy: true });
    await dashboard.runScanTick();
    expect(runDispatcherMock).toHaveBeenCalled();
  });

  it("increments rejection counter on QUALITY_REJECTED", async () => {
    getWatchlistSymbolsMock.mockResolvedValue(["SHOP.TO"]);
    runV1Mock.mockResolvedValue({
      outcome: "QUALITY_REJECTED",
      symbol: "SHOP.TO",
      signal: { id: "breakout" },
      reasons: ["DATA_STALE"],
      quality: { passed: false, rejectedReasons: ["DATA_STALE"], score: 12, factors: [] },
    });
    const { dashboard } = makeDashboard();
    await dashboard.runScanTick();
    const state = dashboard.getState();
    expect(state.totalRejections).toBe(1);
  });

  it("captures thrown errors as ENGINE_FAULT entries", async () => {
    getWatchlistSymbolsMock.mockResolvedValue(["BAD.TO"]);
    runV1Mock.mockRejectedValueOnce(new Error("upstream feed down"));
    const { dashboard } = makeDashboard();
    await dashboard.runScanTick();
    const state = dashboard.getState();
    expect(state.scanBuffer[0].outcome).toBe("ENGINE_FAULT");
    expect(state.scanBuffer[0].detail).toContain("upstream feed down");
  });
});

// ─── Dashboard: REPL via char-by-char input ────────────────────────────────

describe("Dashboard REPL", () => {
  it("appends typed characters and submits on enter", async () => {
    const { dashboard, stdin } = makeDashboard({ stdoutIsTTY: false });
    const state = dashboard.getState();
    prismaMock.engineJournalEntry.findMany.mockResolvedValueOnce([]);
    stdin.emitData("h");
    stdin.emitData("e");
    stdin.emitData("l");
    stdin.emitData("p");
    expect(state.commandBuffer).toBe("help");
    stdin.emitData("\r");
    await flushAsync();
    expect(state.commandOutput).toContain("Available commands");
  });

  it("backspace removes the trailing character", () => {
    const { dashboard, stdin } = makeDashboard({ stdoutIsTTY: false });
    const state = dashboard.getState();
    stdin.emitData("r");
    stdin.emitData("u");
    stdin.emitData("n");
    stdin.emitData("\u007f");
    expect(state.commandBuffer).toBe("ru");
  });

  it("Ctrl-C clears the command buffer when input is non-empty", () => {
    const { dashboard, stdin } = makeDashboard({ stdoutIsTTY: false });
    const state = dashboard.getState();
    stdin.emitData("r");
    stdin.emitData("\u0003");
    expect(state.commandBuffer).toBe("");
    expect(state.commandOutput).toBe("(input cleared)");
  });

  it("rejects unknown commands", async () => {
    const { dashboard, stdin } = makeDashboard({ stdoutIsTTY: false });
    const state = dashboard.getState();
    stdin.emitData("nope");
    stdin.emitData("\r");
    await flushAsync();
    expect(state.commandOutput).toContain("unknown command: nope");
  });

  it("help command lists every documented command", async () => {
    const result = await commandHandlers.help({ dashboard: {} as Dashboard }, []);
    const lines = result.output.split("\n").map((line) => line.trim());
    for (const name of ["run", "scan", "journal", "reject", "kill", "risk", "profile", "regime", "score", "plan", "trades", "clear", "help"]) {
      expect(lines.some((line) => line.includes(name))).toBe(true);
    }
  });

  it("journal handler formats entries and reports empty result", async () => {
    prismaMock.engineJournalEntry.findMany.mockReset();
    prismaMock.engineJournalEntry.findMany.mockResolvedValueOnce([
      {
        id: "j-1",
        occurredAt: new Date("2026-01-15T15:30:00.000Z"),
        eventType: "TRADE_PLANNED",
        symbol: "BTE.TO",
        reasonCodes: [],
      },
    ] as never);
    const result = await commandHandlers.journal({ dashboard: {} as Dashboard }, ["5"]);
    expect(prismaMock.engineJournalEntry.findMany).toHaveBeenCalled();
    expect(result.output).toContain("TRADE_PLANNED");
    expect(result.output).toContain("BTE.TO");
  });

  it("reject handler formats RejectedTrigger rows", async () => {
    prismaMock.rejectedTrigger.findMany.mockResolvedValueOnce([
      {
        symbol: "RY.TO",
        setup: "BREAKOUT",
        triggerTime: new Date("2026-01-15T15:30:00.000Z"),
        candidateScore: 42,
        reasonCodes: ["SCORE_BELOW_THRESHOLD"],
      },
    ] as never);
    const result = await commandHandlers.reject({ dashboard: {} as Dashboard }, []);
    expect(result.output).toContain("RY.TO");
    expect(result.output).toContain("BREAKOUT");
  });

  it("kill handler reports no active kill switches", async () => {
    prismaMock.engineKillSwitch.findMany.mockResolvedValueOnce([]);
    const result = await commandHandlers.kill({ dashboard: {} as Dashboard }, []);
    expect(result.output).toContain("no active kill switches");
  });

  it("risk handler composes both monitors' status", async () => {
    const { dashboard } = makeDashboard();
    const result = await commandHandlers.risk({ dashboard }, []);
    expect(result.output).toContain("daily-loss: outcome=OK");
    expect(result.output).toContain("consecutive-loss: outcome=OK");
  });

  it("plan handler returns a friendly message when no plan exists", async () => {
    const { dashboard } = makeDashboard();
    prismaMock.tradePlanRecord.findFirst.mockResolvedValueOnce(null);
    const result = await commandHandlers.plan({ dashboard }, ["BTE.TO"]);
    expect(result.output).toContain("no active plan");
  });

  it("trades handler includes the summary line", async () => {
    todayTradesMock.mockResolvedValueOnce({
      trades: [],
      summary: { total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0" },
    });
    const { dashboard } = makeDashboard();
    const result = await commandHandlers.trades({ dashboard }, []);
    expect(result.output).toContain("today:");
  });
});

// ─── Dashboard: non-TTY plain rendering ────────────────────────────────────

describe("Dashboard non-TTY rendering", () => {
  it("writes a scan line to stdout when rendering in non-TTY mode", () => {
    const { dashboard, stdout } = makeDashboard({ stdoutIsTTY: false });
    dashboard.pushScanResult({
      symbol: "BTE.TO",
      outcome: "ENTRY_CREATED",
      detail: "score=87 band=A",
      occurredAt: new Date(),
    });
    dashboard.render();
    const text = stdout.text();
    expect(text).toContain("[scan]");
    expect(text).toContain("BTE.TO");
    expect(text).toContain("ENTRY_CREATED");
  });

  it("writes a journal line to stdout when rendering in non-TTY mode", () => {
    const { dashboard, stdout } = makeDashboard({ stdoutIsTTY: false });
    dashboard.pushJournalEvent({
      id: "j-1",
      occurredAt: new Date(),
      eventType: "ORDER_SUBMITTED",
      symbol: "BTE.TO",
      detail: "qty=100",
    });
    dashboard.render();
    const text = stdout.text();
    expect(text).toContain("[journal]");
    expect(text).toContain("ORDER_SUBMITTED");
  });
});

// ─── Helpers ────────────────────────────────────────────────────────────────

function flushAsync() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

// Silence unused-import warning when these run-only-via-mock references would
// otherwise trip noUnusedLocals / noUnusedParameters rules.
void runWatchlistScannerTickMock;
void runV1Mock;
void getProfileMock;