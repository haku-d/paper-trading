/**
 * Terminal Runner CLI — interactive three-panel terminal dashboard for the
 * autonomous trading runner.
 *
 * Layout (TTY only):
 *   ┌───────────────────────────────┬──────────────────────────────┐
 *   │ LEFT  — scanned symbols       │ Trading journals               │
 *   ├───────────────────────────────┴──────────────────────────────┤
 *   │ BOTTOM — command REPL + status bar                           │
 *   └──────────────────────────────────────────────────────────────┘
 *
 * Falls back to plain console.log output when stdout is not a TTY.
 * No new dependencies: ANSI escapes + Node streams only.
 */
import { EventEmitter } from "node:events";

import { prisma } from "@/lib/db";
import { loadWorkerEnv } from "./env";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runAutonomousChartSignalDispatcher, type DispatcherSymbolResult } from "@/lib/trading-engine/v2-dispatcher";
import { runAutonomousChartSignalForSymbol } from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { getOrCreateActiveTradingProfile } from "@/lib/trading-engine/trading-profile-repository";
import {
  STRATEGY_V2_ENABLED,
} from "@/lib/trading-engine/trading-profile";
import { getXtseSession, systemClock, type Clock } from "@/lib/trading-engine/xtse-calendar";
import { monitorAccountDailyLoss } from "@/lib/trading-engine/daily-loss-monitor";
import { monitorAccountConsecutiveLosses } from "@/lib/trading-engine/consecutive-loss-monitor";
import { listTodayEngineTrades } from "@/lib/trading-engine/today-trades";

// ─────────────────────────────────────────────────────────────────────────────
//  ANSI helpers
// ─────────────────────────────────────────────────────────────────────────────

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const BOLD_FG = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const FG_RED = `${ESC}[31m`;
const FG_GREEN = `${ESC}[32m`;
const FG_YELLOW = `${ESC}[33m`;
const FG_BLUE = `${ESC}[34m`;
const FG_MAGENTA = `${ESC}[35m`;
const FG_CYAN = `${ESC}[36m`;
const FG_GRAY = `${ESC}[90m`;

const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;
const ALT_SCREEN_ON = `${ESC}[?1049h`;
const ALT_SCREEN_OFF = `${ESC}[?1049l`;
const CLEAR_SCREEN = `${ESC}[2J${ESC}[H`;
const CLEAR_LINE = `${ESC}[2K`;

// ─────────────────────────────────────────────────────────────────────────────
//  Constants
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_SYMBOL_LIMIT = 10;
const JOURNAL_POLL_MS = 2_000;
const COUNTER_POLL_MS = 5_000;
const RENDER_INTERVAL_MS = 200;
const SCAN_BUFFER_LIMIT = 1_000;
const JOURNAL_BUFFER_LIMIT = 1_000;
const BOTTOM_HELP_LINES = 14;
const STATUS_BAR_LINES = 3;

// ─────────────────────────────────────────────────────────────────────────────
//  Shared types
// ─────────────────────────────────────────────────────────────────────────────

export type RunnerState = "idle" | "scanning" | "waiting" | "paused" | "errored";

export type ScanTickResult = {
  symbol: string;
  outcome: string;
  /** Per-outcome extra detail (score, band, reasonCodes, etc.). */
  detail?: string;
  occurredAt: Date;
};

export type JournalEventView = {
  id: string;
  occurredAt: Date;
  eventType: string;
  symbol: string | null;
  detail: string;
};

export type DashboardConfig = {
  userId: string | null;
  accountId: string | null;
  intervalMs: number;
  symbolLimit: number;
  useV2Strategy: boolean;
  /** When true, the autonomous runner does not auto-start (read-only). */
  noRunner: boolean;
};

export type CommandContext = {
  dashboard: Dashboard;
};

export type CommandHandler = (ctx: CommandContext, args: string[]) => Promise<{ output: string }>;

// ─────────────────────────────────────────────────────────────────────────────
//  TerminalRenderer
// ─────────────────────────────────────────────────────────────────────────────

export class TerminalRenderer {
  constructor(private readonly stdout: NodeJS.WriteStream) {}

  enterAlternateScreen(): void {
    this.stdout.write(`${ALT_SCREEN_ON}${HIDE_CURSOR}`);
  }

  exitAlternateScreen(): void {
    this.stdout.write(`${SHOW_CURSOR}${ALT_SCREEN_OFF}`);
  }

  clear(): void {
    this.stdout.write(CLEAR_SCREEN);
  }

  write(text: string): void {
    this.stdout.write(text);
  }

  moveTo(row: number, col: number): void {
    this.stdout.write(`${ESC}[${row};${col}H`);
  }

  /**
   * Render a panel from (rowStart,colStart) to (rowEnd,colEnd).
   * The border is drawn first, then the title bar, then `lines`.
   * `lines` longer than the available height are truncated; shorter buffers
   * are padded with blank lines.
   */
  drawPanel(
    rowStart: number,
    colStart: number,
    rowEnd: number,
    colEnd: number,
    title: string,
    lines: ReadonlyArray<string>,
  ): void {
    const width = colEnd - colStart + 1;
    const height = rowEnd - rowStart + 1;
    if (width < 4 || height < 3) return;

    const titleText = ` ${title} `;
    const topBorder = `┌${titleText.padEnd(width - 2, "─").replace(/─+$/, "─".repeat(width - 2 - titleText.length))}┐`;
    // Recompute the top border: title is centered within the top edge.
    const titlePadding = width - 2 - titleText.length;
    const titleLeft = Math.max(0, Math.floor(titlePadding / 2));
    const titleRight = Math.max(0, titlePadding - titleLeft);
    const composedTop =
      "┌" + "─".repeat(titleLeft) + titleText + "─".repeat(titleRight) + "┐";

    this.moveTo(rowStart, colStart);
    this.write(`${DIM}${composedTop}${RESET}`);

    const bottomBorder = "└" + "─".repeat(width - 2) + "┘";
    this.moveTo(rowEnd, colStart);
    this.write(`${DIM}${bottomBorder}${RESET}`);

    // Side borders
    for (let row = rowStart + 1; row < rowEnd; row += 1) {
      this.moveTo(row, colStart);
      this.write(`${DIM}│${RESET}`);
      this.moveTo(row, colEnd);
      this.write(`${DIM}│${RESET}`);
    }

    // Body
    const bodyHeight = height - 2;
    const bodyWidth = width - 2;
    for (let i = 0; i < bodyHeight; i += 1) {
      const line = lines[i] ?? "";
      this.moveTo(rowStart + 1 + i, colStart + 1);
      // Clear the entire body row, then write the (truncated) line.
      this.write(`${CLEAR_LINE}`);
      // Truncate visible length while preserving ANSI sequences inside.
      const truncated = truncateAnsi(line, bodyWidth);
      this.write(truncated);
    }
  }
}

/** Truncate a string containing ANSI sequences to approximately `width` cells. */
function truncateAnsi(text: string, width: number): string {
  if (width <= 0) return "";
  let visible = 0;
  let output = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === ESC && text[i + 1] === "[") {
      const end = text.indexOf("m", i + 2);
      if (end === -1) return output;
      output += text.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (visible >= width) break;
    output += text[i];
    visible += 1;
    i += 1;
  }
  return output + RESET;
}

// ─────────────────────────────────────────────────────────────────────────────
//  TerminalInput
// ─────────────────────────────────────────────────────────────────────────────

export class TerminalInput extends EventEmitter {
  private raw = false;

  constructor(private readonly stdin: NodeJS.ReadStream) {
    super();
    const stdinAny = stdin as unknown as { isTTY?: boolean; setRawMode?: (mode: boolean) => void };
    if (stdinAny.isTTY && typeof stdinAny.setRawMode === "function") {
      stdinAny.setRawMode(true);
      this.raw = true;
      stdin.resume();
      stdin.setEncoding("utf8");
      stdin.on("data", (data: string | Buffer) => {
        const str = typeof data === "string" ? data : data.toString("utf8");
        for (const ch of str) {
          if (ch === "\u0003") {
            this.emit("ctrl-c");
          } else if (ch === "\r" || ch === "\n") {
            this.emit("enter");
          } else if (ch === "\u007f" || ch === "\b") {
            this.emit("backspace");
          } else if (ch === "\u001b") {
            this.emit("escape");
          } else if (ch.charCodeAt(0) >= 32) {
            this.emit("char", ch);
          }
        }
      });
    }
  }

  isInteractive(): boolean {
    return this.raw;
  }

  close(): void {
    if (!this.raw) return;
    const stdinAny = this.stdin as unknown as { setRawMode?: (mode: boolean) => void };
    if (typeof stdinAny.setRawMode === "function") {
      stdinAny.setRawMode(false);
    }
    this.stdin.pause();
    this.raw = false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  State + buffers
// ─────────────────────────────────────────────────────────────────────────────

export type DashboardState = {
  config: DashboardConfig;
  runnerState: RunnerState;
  runnerStateDetail: string;
  userId: string | null;
  accountId: string | null;
  useV2Strategy: boolean;
  intervalMs: number;
  symbolLimit: number;

  totalScans: number;
  totalEntries: number;
  totalRejections: number;
  totalJournals: number;
  lastError: string | null;

  watchingSymbols: string[];

  scanBuffer: ScanTickResult[];
  journalBuffer: JournalEventView[];

  commandBuffer: string;
  commandHistory: string[];
  commandOutput: string;
  working: boolean;
};

export function createInitialState(config: DashboardConfig): DashboardState {
  return {
    config,
    runnerState: "idle",
    runnerStateDetail: "",
    userId: config.userId,
    accountId: config.accountId,
    useV2Strategy: config.useV2Strategy,
    intervalMs: config.intervalMs,
    symbolLimit: config.symbolLimit,
    totalScans: 0,
    totalEntries: 0,
    totalRejections: 0,
    totalJournals: 0,
    lastError: null,
    watchingSymbols: [],
    scanBuffer: [],
    journalBuffer: [],
    commandBuffer: "",
    commandHistory: [],
    commandOutput: "(no command run yet — type `help` to see available commands)",
    working: false,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Formatting
// ─────────────────────────────────────────────────────────────────────────────

function padRight(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, width);
  return text + " ".repeat(width - text.length);
}

function padLeft(value: string | number, width: number): string {
  const text = String(value);
  if (text.length >= width) return text.slice(0, width);
  return " ".repeat(width - text.length) + text;
}

function fmtTime(d: Date): string {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

const OUTCOME_COLOR: Record<string, string> = {
  ENTRY_CREATED: FG_GREEN + BOLD_FG,
  TRADE_PLANNED: FG_CYAN,
  SIGNAL_TRIGGERED: FG_CYAN,
  ORDER_SUBMITTED: FG_CYAN,
  ORDER_FILLED: FG_GREEN,
  TRADE_COMPLETED: FG_GREEN,
  NO_SIGNAL: FG_GRAY,
  RISK_RELEASED: FG_GRAY,
  BLOCKED: FG_YELLOW,
  QUALITY_REJECTED: FG_YELLOW,
  SIGNAL_REJECTED: FG_YELLOW,
  TRADE_REJECTED: FG_RED,
  SEQUENCE_IGNORED: FG_YELLOW,
  ENGINE_FAULT: FG_RED + BOLD_FG,
};

function colorizeOutcome(outcome: string): string {
  const c = OUTCOME_COLOR[outcome] ?? "";
  return c ? `${c}${outcome}${RESET}` : outcome;
}

function formatScanLine(r: ScanTickResult): string {
  const time = FG_GRAY + fmtTime(r.occurredAt) + RESET;
  const sym = BOLD_FG + padRight(r.symbol, 8) + RESET;
  const out = padRight(colorizeOutcome(r.outcome), 18);
  const detail = r.detail ? ` ${r.detail}` : "";
  return `${time}  ${sym} ${out}${detail}`;
}

function formatJournalLine(e: JournalEventView): string {
  const time = FG_GRAY + fmtTime(e.occurredAt) + RESET;
  const out = padRight(colorizeOutcome(e.eventType), 22);
  const sym = padRight(e.symbol ?? "—", 8);
  return `${time}  ${out} ${sym} ${e.detail}`;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Command handlers
// ─────────────────────────────────────────────────────────────────────────────

type DashboardAccessor = {
  getState(): DashboardState;
  startRunner(): void;
  stopRunner(): void;
  clearCommandOutput(): void;
};

function parseLimitArg(args: string[], fallback: number): number {
  const raw = args.find((a) => /^\d+$/.test(a));
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, 500);
}

function symbolArg(args: string[]): string | null {
  for (const a of args) {
    if (a.startsWith("--")) continue;
    if (/^[A-Za-z][\w.\-]{0,15}$/.test(a)) return a.toUpperCase();
  }
  return null;
}

const commandHelp: Array<{ line: string; desc: string }> = [
  { line: "run [userId] [accountId] [--v2]", desc: "Start the autonomous runner" },
  { line: "scan [--symbol SYM] [--v2]", desc: "Run a single scan tick" },
  { line: "journal [limit]", desc: "Show the journal of last N entries" },
  { line: "reject [limit]", desc: "Show recent rejected triggers" },
  { line: "kill", desc: "Show active kill switches" },
  { line: "risk", desc: "Show daily/consecutive loss monitors" },
  { line: "profile", desc: "Show active trading profile" },
  { line: "regime", desc: "Show market regime classification" },
  { line: "score [symbol]", desc: "Show v2 score components" },
  { line: "plan [symbol]", desc: "Show v2 plan fields for a symbol" },
  { line: "trades [limit]", desc: "Show today's trade episodes" },
  { line: "clear", desc: "Clear the screen" },
  { line: "help", desc: "Show this help" },
  { line: "q / quit / Ctrl-C", desc: "Quit the CLI" },
];

export const commandHandlers: Record<string, CommandHandler> = {
  run: async ({ dashboard }, args) => {
    const state = dashboard.getState();
    const userId = args[0] ?? state.userId;
    const accountId = args[1] ?? state.accountId;
    const useV2 = args.includes("--v2");
    if (!userId || !accountId) {
      return { output: "Usage: run <userId> <accountId> [--v2]" };
    }
    dashboard.applyConfigOverrides({ userId, accountId, useV2Strategy: useV2 });
    dashboard.startRunner();
    return {
      output: `✓ runner started for userId=${userId}, accountId=${accountId}${useV2 ? " (v2 mode)" : ""}`,
    };
  },
  scan: async ({ dashboard }, args) => {
    const state = dashboard.getState();
    const symbol = symbolArg(args);
    const useV2 = args.includes("--v2");
    if (!state.userId || !state.accountId) {
      return { output: "Error: run `run <userId> <accountId>` first to set context." };
    }
    await dashboard.runScanTick({ symbol: symbol ?? undefined, useV2 });
    return {
      output: `✓ scan tick completed (${symbol ? `symbol=${symbol}` : "watchlist"}${useV2 ? ", v2" : ""})`,
    };
  },
  journal: async ({ dashboard: _dashboard }, args) => {
    const limit = parseLimitArg(args, 50);
    const entries = await prisma.engineJournalEntry.findMany({
      orderBy: { occurredAt: "desc" },
      take: limit,
      select: {
        id: true,
        occurredAt: true,
        eventType: true,
        symbol: true,
        reasonCodes: true,
      },
    });
    if (entries.length === 0) return { output: "(no journal entries)" };
    const lines = entries.map((entry) => {
        const reasons = Array.isArray(entry.reasonCodes) ? entry.reasonCodes.join(",") : "";
        return `${fmtTime(entry.occurredAt)}  ${padRight(entry.eventType, 22)} ${padRight(entry.symbol ?? "—", 8)}${reasons ? ` ${reasons}` : ""}`;
      });
    return { output: lines.join("\n") };
  },
  reject: async (_ctx, args) => {
    const limit = parseLimitArg(args, 20);
    const rows = await prisma.rejectedTrigger.findMany({
      orderBy: { recordedAt: "desc" },
      take: limit,
      select: {
        symbol: true,
        setup: true,
        triggerTime: true,
        candidateScore: true,
        reasonCodes: true,
      },
    });
    if (rows.length === 0) return { output: "(no rejected triggers)" };
    const lines = rows.map((r) => {
      const score = r.candidateScore ?? "—";
      const reasons = Array.isArray(r.reasonCodes) ? r.reasonCodes.join(",") : "";
      return `${fmtTime(r.triggerTime)}  ${padRight(r.symbol, 8)} ${padRight(r.setup, 18)} score=${score} ${reasons}`;
    });
    return { output: lines.join("\n") };
  },
  kill: async (_ctx) => {
    const rows = await prisma.engineKillSwitch.findMany({
      where: { active: true },
      orderBy: { activatedAt: "desc" },
      take: 50,
      select: {
        scope: true,
        accountId: true,
        reasonCode: true,
        reason: true,
        activatedAt: true,
      },
    });
    if (rows.length === 0) return { output: "✓ no active kill switches" };
    const lines = rows.map((k) => {
      const acct = k.accountId ?? "—";
      return `${fmtTime(k.activatedAt)}  ${padRight(k.scope, 8)} acct=${padRight(acct, 10)} ${k.reasonCode}: ${k.reason ?? ""}`;
    });
    return { output: lines.join("\n") };
  },
  risk: async ({ dashboard }, _args) => {
    const state = dashboard.getState();
    if (!state.accountId) return { output: "Error: no accountId set. Run `run <userId> <accountId>` first." };
    const [daily, consecutive] = await Promise.all([
      monitorAccountDailyLoss({ accountId: state.accountId }),
      monitorAccountConsecutiveLosses({ accountId: state.accountId }),
    ]);
    const lines: string[] = [];
    lines.push(`daily-loss: outcome=${daily.outcome}${daily.outcome === "HALTED" ? ` lossPct=${(daily.lossPercent ?? 0).toFixed(2)}% threshold=${(daily.thresholdPercent ?? 0).toFixed(2)}%` : ""}`);
    lines.push(`consecutive-loss: outcome=${consecutive.outcome} count=${consecutive.consecutiveLosses} threshold=${consecutive.threshold}`);
    return { output: lines.join("\n") };
  },
  profile: async ({ dashboard }, _args) => {
    const state = dashboard.getState();
    if (!state.userId || !state.accountId) {
      return { output: "Error: run `run <userId> <accountId>` first." };
    }
    const profile = await getOrCreateActiveTradingProfile({ userId: state.userId, accountId: state.accountId });
    const version = profile.activeVersion ?? null;
    const summary = {
      profileId: profile.profile.id,
      name: profile.profile.name,
      schemaVersion: version?.schemaVersion ?? "—",
      version: version?.version ?? null,
      status: version?.status ?? null,
    };
    return { output: JSON.stringify(summary, null, 2) };
  },
  regime: async (_ctx) => {
    const session = getXtseSession(systemClock);
    if (!session.isOpen) {
      return { output: `market closed — status=${session.status} reason=${session.reason ?? "—"}` };
    }
    // The market-regime computation requires a bar stream; we surface the
    // session summary so the operator knows the proxy context is alive.
    return {
      output: `session=${session.sessionDate} status=${session.status} open=${session.openAt?.toISOString() ?? "—"} close=${session.closeAt?.toISOString() ?? "—"}`,
    };
  },
  score: async ({ dashboard }, args) => {
    const symbol = symbolArg(args);
    if (!symbol) return { output: "Usage: score <symbol>" };
    const state = dashboard.getState();
    if (!state.userId || !state.accountId) return { output: "Error: no account context." };
    const profile = await getOrCreateActiveTradingProfile({
      userId: state.userId,
      accountId: state.accountId,
    });
    const snapshot = (profile as unknown as { snapshot?: { profileId?: string; schemaVersion?: string } }).snapshot;
    return {
      output: `score for ${symbol}\n  profile=${snapshot?.profileId ?? "—"}\n  schemaVersion=${snapshot?.schemaVersion ?? "—"}\n  STRATEGY_V2_ENABLED=${STRATEGY_V2_ENABLED}\n  (live breakdown not yet wired — run a scan tick to populate)`,
    };
  },
  plan: async ({ dashboard }, args) => {
    const symbol = symbolArg(args);
    if (!symbol) return { output: "Usage: plan <symbol>" };
    const state = dashboard.getState();
    if (!state.accountId) return { output: "Error: no account context." };
    const plan = await prisma.tradePlanRecord.findFirst({
      where: { accountId: state.accountId, symbol, status: { in: ["PLANNED", "OBSERVING"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, symbol: true, strategyVersionId: true, exitModel: true, gapBand: true, createdAt: true },
    });
    if (!plan) return { output: `(no active plan for ${symbol})` };
    return {
      output: `plan=${plan.id} symbol=${plan.symbol} status=${plan.status} strategy=${plan.strategyVersionId ?? "—"} exit=${plan.exitModel ?? "—"} gap=${plan.gapBand ?? "—"} created=${plan.createdAt.toISOString()}`,
    };
  },
  trades: async ({ dashboard }, args) => {
    const state = dashboard.getState();
    if (!state.accountId) return { output: "Error: no account context." };
    const limit = parseLimitArg(args, 25);
    const result = await listTodayEngineTrades({ accountId: state.accountId });
    const trades = result.trades.slice(0, limit);
    const header = `today: total=${result.summary.total} holding=${result.summary.holding} wins=${result.summary.wins} losses=${result.summary.losses} pnl=${result.summary.totalPnl}`;
    if (trades.length === 0) return { output: `${header}\n(no trades)` };
    const lines = trades.map(
      (t) => `${padRight(t.symbol, 8)} ${padRight(t.status, 8)} opened=${t.openedAt ?? "—"} closed=${t.closedAt ?? "—"} pnl=${t.realizedPnl ?? "—"}`,
    );
    return { output: [header, ...lines].join("\n") };
  },
  clear: async ({ dashboard }) => {
    dashboard.clearCommandOutput();
    return { output: "" };
  },
  help: async () => {
    const lines = [
      "Available commands:",
      ...commandHelp.map((c) => `  ${padRight(c.line, 38)} ${c.desc}`),
    ];
    return { output: lines.join("\n") };
  },
  q: async ({ dashboard }) => {
    dashboard.requestShutdown();
    return { output: "" };
  },
  quit: async ({ dashboard }) => {
    dashboard.requestShutdown();
    return { output: "" };
  },
};

// Aliases for convenience.
commandHandlers["?"] = commandHandlers.help;

// ─────────────────────────────────────────────────────────────────────────────
//  Dashboard
// ─────────────────────────────────────────────────────────────────────────────

export type DashboardOptions = {
  renderer: TerminalRenderer;
  input: TerminalInput;
  stdout: NodeJS.WriteStream;
  config: DashboardConfig;
  clock?: Clock;
  renderIntervalMs?: number;
};

type RenderLayout = {
  left: { rowStart: number; rowEnd: number; colStart: number; colEnd: number };
  right: { rowStart: number; rowEnd: number; colStart: number; colEnd: number };
  bottom: { rowStart: number; rowEnd: number; colStart: number; colEnd: number };
  width: number;
  height: number;
};

export class Dashboard {
  private readonly renderer: TerminalRenderer;
  private readonly input: TerminalInput;
  private readonly stdout: NodeJS.WriteStream;
  private readonly clock: Clock;
  private readonly renderIntervalMs: number;

  private state: DashboardState;
  private renderTimer: ReturnType<typeof setInterval> | null = null;
  private runnerTimer: ReturnType<typeof setInterval> | null = null;
  private journalPollTimer: ReturnType<typeof setInterval> | null = null;
  private counterPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastJournalPollAt: Date | null = null;
  private lastTickAt: number | null = null;
  private nextTickAt: number | null = null;
  private scanningNow = false;
  private shuttingDown = false;
  private scanQueueResolvers: Array<() => void> = [];

  constructor(options: DashboardOptions) {
    this.renderer = options.renderer;
    this.input = options.input;
    this.stdout = options.stdout;
    this.clock = options.clock ?? systemClock;
    this.renderIntervalMs = options.renderIntervalMs ?? RENDER_INTERVAL_MS;
    this.state = createInitialState(options.config);

    this.input.on("ctrl-c", () => this.handleCtrlC());
    this.input.on("enter", () => this.handleEnter());
    this.input.on("backspace", () => this.handleBackspace());
    this.input.on("char", (ch: string) => this.handleChar(ch));
  }

  // ─── Public API ────────────────────────────────────────────────────────

  getState(): DashboardState {
    return this.state;
  }

  applyConfigOverrides(overrides: Partial<DashboardConfig>): void {
    if (overrides.userId !== undefined) this.state.userId = overrides.userId;
    if (overrides.accountId !== undefined) this.state.accountId = overrides.accountId;
    if (overrides.useV2Strategy !== undefined) this.state.useV2Strategy = overrides.useV2Strategy;
    if (overrides.intervalMs !== undefined) this.state.intervalMs = overrides.intervalMs;
    if (overrides.symbolLimit !== undefined) this.state.symbolLimit = overrides.symbolLimit;
    if (this.state.config) {
      this.state.config = { ...this.state.config, ...overrides };
    }
  }

  clearCommandOutput(): void {
    this.state.commandOutput = "";
  }

  requestShutdown(): void {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    void this.shutdown();
  }

  start(): void {
    this.renderer.enterAlternateScreen();
    this.startRenderLoop();
    this.startJournalPolling();
    this.startCounterPolling();
    if (!this.state.config.noRunner && this.state.userId && this.state.accountId) {
      this.startRunner();
    } else {
      this.setRunnerState("idle", "awaiting `run` command");
    }
    this.render();
  }

  /** Begin the autonomous runner loop. */
  startRunner(): void {
    if (!this.state.userId || !this.state.accountId) {
      this.state.commandOutput = "Error: cannot start runner without userId/accountId.";
      return;
    }
    if (this.runnerTimer) return;
    this.setRunnerState("waiting", "");
    // Kick off an initial scan immediately so the LEFT panel populates.
    void this.runTick({});
    this.runnerTimer = setInterval(() => {
      void this.runTick({});
    }, this.state.intervalMs);
    if (typeof this.runnerTimer.unref === "function") this.runnerTimer.unref();
    this.state.commandOutput = `✓ runner started (interval=${this.state.intervalMs}ms, limit=${this.state.symbolLimit}, v2=${this.state.useV2Strategy})`;
  }

  stopRunner(): void {
    if (this.runnerTimer) {
      clearInterval(this.runnerTimer);
      this.runnerTimer = null;
    }
    this.setRunnerState("paused", "stopped via command");
  }

  /** Drive a single scan tick (optionally for one symbol). */
  async runScanTick(options: { symbol?: string; useV2?: boolean } = {}): Promise<void> {
    await this.runTick(options);
  }

  async runTick(options: { symbol?: string; useV2?: boolean } = {}): Promise<void> {
    if (this.scanningNow) {
      // Coalesce concurrent ticks; queue one deferred resolve.
      return new Promise<void>((resolve) => this.scanQueueResolvers.push(resolve));
    }
    if (!this.state.userId) {
      this.state.lastError = "No userId configured";
      this.setRunnerState("errored", this.state.lastError);
      return;
    }
    this.scanningNow = true;
    const startedAt = this.clock.now();
    this.lastTickAt = startedAt.getTime();
    this.setRunnerState("scanning", `running tick @ ${fmtTime(startedAt)}`);
    this.state.totalScans += 1;

    try {
      const symbols = options.symbol
        ? [options.symbol.toUpperCase()]
        : await this.resolveSymbols();
      this.state.watchingSymbols = symbols;
      const useV2 = options.useV2 ?? this.state.useV2Strategy;
      for (const symbol of symbols) {
        await this.scanOneSymbol(symbol, useV2);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.lastError = message;
      this.setRunnerState("errored", message);
    } finally {
      this.scanningNow = false;
      const finishedAt = this.clock.now();
      this.nextTickAt = (this.runnerTimer ? this.lastTickAt ?? finishedAt.getTime() : null) + this.state.intervalMs;
      if (this.runnerTimer) {
        this.setRunnerState("waiting", `next tick in ${Math.max(0, Math.round((this.nextTickAt - finishedAt.getTime()) / 100) / 10)}s`);
      }
      const queued = this.scanQueueResolvers.splice(0);
      for (const resolve of queued) resolve();
    }
  }

  private async resolveSymbols(): Promise<string[]> {
    if (!this.state.userId || !this.state.accountId) return [];
    return getCurrentUserWatchlistSymbols(this.state.userId, this.state.symbolLimit);
  }

  private async scanOneSymbol(symbol: string, useV2: boolean): Promise<void> {
    if (!this.state.userId || !this.state.accountId) return;
    try {
      const result: DispatcherSymbolResult = useV2
        ? await runAutonomousChartSignalDispatcher({
            userId: this.state.userId,
            accountId: this.state.accountId,
            symbol,
            asOf: this.clock.now(),
          })
        : await runAutonomousChartSignalForSymbol({
            userId: this.state.userId,
            accountId: this.state.accountId,
            symbol,
            asOf: this.clock.now(),
          });
      const detail = describeResult(result);
      this.pushScanResult({
        symbol,
        outcome: result.outcome,
        detail,
        occurredAt: this.clock.now(),
      });
      this.bumpCounters(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.pushScanResult({
        symbol,
        outcome: "ENGINE_FAULT",
        detail: message,
        occurredAt: this.clock.now(),
      });
      this.state.totalRejections += 1;
    }
  }

  private bumpCounters(result: DispatcherSymbolResult): void {
    if (result.outcome === "ENTRY_CREATED" || result.outcome === "EXIT_CREATED") {
      this.state.totalEntries += 1;
    } else if (
      result.outcome === "QUALITY_REJECTED" ||
      result.outcome === "SIGNAL_REJECTED" ||
      result.outcome === "TRADE_REJECTED" ||
      result.outcome === "BLOCKED" ||
      result.outcome === "SEQUENCE_IGNORED"
    ) {
      this.state.totalRejections += 1;
    }
  }

  // ─── Buffers ───────────────────────────────────────────────────────────

  pushScanResult(result: ScanTickResult): void {
    this.state.scanBuffer.unshift(result);
    if (this.state.scanBuffer.length > SCAN_BUFFER_LIMIT) {
      this.state.scanBuffer.length = SCAN_BUFFER_LIMIT;
    }
  }

  pushJournalEvent(event: JournalEventView): void {
    this.state.journalBuffer.unshift(event);
    if (this.state.journalBuffer.length > JOURNAL_BUFFER_LIMIT) {
      this.state.journalBuffer.length = JOURNAL_BUFFER_LIMIT;
    }
    this.state.totalJournals += 1;
  }

  // ─── Rendering ────────────────────────────────────────────────────────

  startRenderLoop(): void {
    if (this.renderTimer) return;
    this.renderTimer = setInterval(() => this.render(), this.renderIntervalMs);
    if (typeof this.renderTimer.unref === "function") this.renderTimer.unref();
  }

  stopRenderLoop(): void {
    if (!this.renderTimer) return;
    clearInterval(this.renderTimer);
    this.renderTimer = null;
  }

  render(): void {
    if (!this.stdout.isTTY) {
      // Non-TTY mode: render to plain logs, one line per event since last flush.
      this.renderPlain();
      return;
    }
    const layout = this.computeLayout();
    this.renderer.clear();
    this.renderLeftPanel(layout);
    this.renderRightPanel(layout);
    this.renderBottomPanel(layout);
    this.renderCursor(layout);
  }

  private computeLayout(): RenderLayout {
    const width = Math.max(this.stdout.columns ?? 80, 60);
    const height = Math.max(this.stdout.rows ?? 24, 20);
    const splitCol = Math.floor(width / 2);
    const topHeight = Math.max(8, height - (BOTTOM_HELP_LINES + STATUS_BAR_LINES + 2));
    return {
      width,
      height,
      left: { rowStart: 1, rowEnd: topHeight, colStart: 1, colEnd: splitCol },
      right: { rowStart: 1, rowEnd: topHeight, colStart: splitCol + 1, colEnd: width },
      bottom: { rowStart: topHeight + 1, rowEnd: height, colStart: 1, colEnd: width },
    };
  }

  private renderLeftPanel(layout: RenderLayout): void {
    const panel = layout.left;
    const innerHeight = panel.rowEnd - panel.rowStart - 1;
    const headerLines = [
      `${BOLD_FG}LEFT — scanned symbols${RESET}`,
      `${DIM}time     symbol   outcome            detail${RESET}`,
    ];
    const lines = [...headerLines, ...this.state.scanBuffer.map(formatScanLine)].slice(
      0,
      Math.max(0, innerHeight - 1),
    );
    this.renderer.drawPanel(panel.rowStart, panel.colStart, panel.rowEnd, panel.colEnd, "SCANNED ITEMS", lines);
  }

  private renderRightPanel(layout: RenderLayout): void {
    const panel = layout.right;
    const innerHeight = panel.rowEnd - panel.rowStart - 1;
    const headerLines = [
      `${BOLD_FG}RIGHT — trading journals${RESET}`,
      `${DIM}time     event                  symbol   detail${RESET}`,
    ];
    const lines = [...headerLines, ...this.state.journalBuffer.map(formatJournalLine)].slice(
      0,
      Math.max(0, innerHeight - 1),
    );
    this.renderer.drawPanel(panel.rowStart, panel.colStart, panel.rowEnd, panel.colEnd, "JOURNALS", lines);
  }

  private renderBottomPanel(layout: RenderLayout): void {
    const panel = layout.bottom;
    const statusLines = this.renderStatusBar(layout.width);
    const helpLines = this.renderHelp();
    const promptLines = this.renderPrompt(layout.width);
    const separator = `${DIM}${"─".repeat(layout.width - 2)}${RESET}`;

    const lines = [
      statusLines.title,
      statusLines.status,
      separator,
      ...helpLines,
      separator,
      promptLines.prompt,
      ...promptLines.output,
    ];
    this.renderer.drawPanel(
      panel.rowStart,
      panel.colStart,
      panel.rowEnd,
      panel.colEnd,
      "COMMANDS",
      lines,
    );
  }

  private renderStatusBar(width: number): { title: string; status: string } {
    const stateColor = this.state.runnerState === "errored"
      ? FG_RED
      : this.state.runnerState === "paused"
        ? FG_YELLOW
        : this.state.runnerState === "scanning"
          ? FG_CYAN
          : FG_GREEN;
    const stateLabel = `${stateColor}${this.state.runnerState.toUpperCase()}${RESET}`;
    const counter = `${FG_GRAY}#${RESET} scans=${padLeft(this.state.totalScans, 4)} entries=${padLeft(this.state.totalEntries, 4)} rejected=${padLeft(this.state.totalRejections, 4)} journals=${padLeft(this.state.totalJournals, 4)}`;
    const watch = this.state.watchingSymbols.length
      ? `${FG_GRAY}watch:${RESET} ${this.state.watchingSymbols.slice(0, 8).join(" ")}`
      : `${FG_GRAY}(no symbols loaded)${RESET}`;
    return {
      title: `${BOLD_FG}STATUS${RESET}  ${stateLabel}  ${counter}  ${watch}`,
      status: this.state.runnerStateDetail || " ",
    };
  }

  private renderHelp(): string[] {
    const lines: string[] = [`${BOLD_FG}Available commands${RESET}`];
    for (const c of commandHelp) {
      lines.push(`  ${padRight(c.line, 38)} ${FG_GRAY}${c.desc}${RESET}`);
    }
    return lines;
  }

  private renderPrompt(width: number): { prompt: string; output: string[] } {
    const prompt = `${FG_CYAN}>${RESET} ${this.state.commandBuffer}`;
    const outputLines = this.state.commandOutput.split("\n").slice(-6);
    return { prompt, output: outputLines };
  }

  private renderCursor(_layout: RenderLayout): void {
    const cursorRow = this.stdout.rows ?? 24;
    const cursorCol = 4 + this.state.commandBuffer.length;
    this.renderer.moveTo(cursorRow, cursorCol);
    this.stdout.write(SHOW_CURSOR);
  }

  private renderPlain(): void {
    // In non-TTY mode we only flush new entries to stdout, mimicking a log.
    for (const r of this.state.scanBuffer.slice(0, 5)) {
      this.stdout.write(`[scan] ${r.occurredAt.toISOString()} ${r.symbol} ${r.outcome}${r.detail ? " " + r.detail : ""}\n`);
    }
    for (const e of this.state.journalBuffer.slice(0, 5)) {
      this.stdout.write(`[journal] ${e.occurredAt.toISOString()} ${e.eventType} ${e.symbol ?? "—"}${e.detail ? " " + e.detail : ""}\n`);
    }
  }

  // ─── Journal / counter polling ────────────────────────────────────────

  private startJournalPolling(): void {
    if (this.journalPollTimer) return;
    this.lastJournalPollAt = null;
    const tick = async () => {
      if (this.shuttingDown) return;
      try {
        const entries = await prisma.engineJournalEntry.findMany({
          where: this.lastJournalPollAt
            ? { occurredAt: { gt: this.lastJournalPollAt } }
            : {},
          orderBy: { occurredAt: "asc" },
          take: 200,
          select: {
            id: true,
            occurredAt: true,
            eventType: true,
            symbol: true,
            reasonCodes: true,
            payload: true,
          },
        });
        for (const entry of entries) {
          this.lastJournalPollAt = entry.occurredAt;
          const reasons = Array.isArray(entry.reasonCodes) ? entry.reasonCodes.join(",") : "";
          this.pushJournalEvent({
            id: entry.id,
            occurredAt: entry.occurredAt,
            eventType: entry.eventType,
            symbol: entry.symbol,
            detail: reasons || summarizePayload(entry.payload),
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.state.lastError = message;
      }
    };
    void tick();
    this.journalPollTimer = setInterval(() => void tick(), JOURNAL_POLL_MS);
    if (typeof this.journalPollTimer.unref === "function") this.journalPollTimer.unref();
  }

  private stopJournalPolling(): void {
    if (!this.journalPollTimer) return;
    clearInterval(this.journalPollTimer);
    this.journalPollTimer = null;
  }

  private startCounterPolling(): void {
    if (this.counterPollTimer) return;
    const tick = async () => {
      if (this.shuttingDown || !this.state.accountId) return;
      try {
        const [scans, _ens, _rejs] = await Promise.all([
          prisma.engineJournalEntry.count({ where: { accountId: this.state.accountId as string } }),
          prisma.tradePlanRecord.count({ where: { accountId: this.state.accountId as string, status: "PLANNED" } }),
          prisma.rejectedTrigger.count({ where: { accountId: this.state.accountId as string } }),
        ]);
        // These are surfaced as informational counters; LEFT panel already
        // shows per-tick counts. Hooks here for future aggregate metrics.
        void scans;
      } catch {
        // ignore — counter polling is best-effort
      }
    };
    this.counterPollTimer = setInterval(() => void tick(), COUNTER_POLL_MS);
    if (typeof this.counterPollTimer.unref === "function") this.counterPollTimer.unref();
  }

  private stopCounterPolling(): void {
    if (!this.counterPollTimer) return;
    clearInterval(this.counterPollTimer);
    this.counterPollTimer = null;
  }

  // ─── Command parsing ──────────────────────────────────────────────────

  private async handleEnter(): Promise<void> {
    const raw = this.state.commandBuffer.trim();
    this.state.commandBuffer = "";
    if (!raw) return;
    this.state.commandHistory.push(raw);
    if (this.state.commandHistory.length > 100) this.state.commandHistory.shift();
    const [name, ...args] = raw.split(/\s+/);
    const handler = commandHandlers[name];
    if (!handler) {
      this.state.commandOutput = `unknown command: ${name}\n(type \`help\` to see available commands)`;
      return;
    }
    this.state.working = true;
    try {
      const result = await handler({ dashboard: this }, args);
      if (result.output) {
        this.state.commandOutput = result.output;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.commandOutput = `error: ${message}`;
      this.state.lastError = message;
    } finally {
      this.state.working = false;
      if (this.shuttingDown) await this.shutdown();
    }
  }

  private handleBackspace(): void {
    if (this.state.commandBuffer.length === 0) return;
    this.state.commandBuffer = this.state.commandBuffer.slice(0, -1);
  }

  private handleChar(ch: string): void {
    if (this.state.commandBuffer.length >= 240) return;
    this.state.commandBuffer += ch;
  }

  private handleCtrlC(): void {
    if (this.state.commandBuffer.length > 0) {
      this.state.commandBuffer = "";
      this.state.commandOutput = "(input cleared)";
      return;
    }
    this.requestShutdown();
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────

  private setRunnerState(state: RunnerState, detail: string): void {
    this.state.runnerState = state;
    this.state.runnerStateDetail = detail;
  }

  async shutdown(): Promise<void> {
    if (!this.shuttingDown) this.shuttingDown = true;
    this.stopRunner();
    this.stopJournalPolling();
    this.stopCounterPolling();
    this.stopRenderLoop();
    this.input.close();
    this.renderer.exitAlternateScreen();
    process.exit(0);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Formatting helpers used by command handlers
// ─────────────────────────────────────────────────────────────────────────────

function describeResult(result: DispatcherSymbolResult): string {
  switch (result.outcome) {
    case "ENTRY_CREATED":
    case "EXIT_CREATED":
      return `plan=${result.lifecycle?.tradeId ?? "—"}${result.signal?.id ? ` setup=${result.signal.id}` : ""}`;
    case "NO_SIGNAL":
      return result.reason ? `reason=${result.reason}` : "";
    case "BLOCKED": {
      const codes = "reasonCodes" in result ? result.reasonCodes.join(",") : "";
      return codes ? `(${codes})` : "";
    }
    case "QUALITY_REJECTED": {
      const reasons = "reasons" in result ? result.reasons.join(",") : "";
      return reasons ? `(${reasons})` : "";
    }
    case "SEQUENCE_IGNORED": {
      return "sequenceOutcome" in result && "reason" in result
        ? `${result.sequenceOutcome} (${result.reason})`
        : "";
    }
    case "ERROR":
      return "";
    default:
      return "";
  }
}

function summarizePayload(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  try {
    const obj = payload as Record<string, unknown>;
    const keys = Object.keys(obj).slice(0, 4);
    return keys.map((k) => `${k}=${JSON.stringify(obj[k])}`).join(" ").slice(0, 80);
  } catch {
    return "";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  CLI argument parsing
// ─────────────────────────────────────────────────────────────────────────────

export function parseCliArgs(argv: ReadonlyArray<string>): DashboardConfig {
  const positional: string[] = [];
  let userId: string | null = null;
  let accountId: string | null = null;
  let intervalMs = DEFAULT_INTERVAL_MS;
  let symbolLimit = DEFAULT_SYMBOL_LIMIT;
  let useV2Strategy = false;
  let noRunner = false;
  for (const arg of argv) {
    if (arg === "--v2") useV2Strategy = true;
    else if (arg === "--no-runner") noRunner = true;
    else if (arg.startsWith("--interval=")) {
      const parsed = parseInt(arg.slice("--interval=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) intervalMs = parsed;
    } else if (arg.startsWith("--symbols=")) {
      const parsed = parseInt(arg.slice("--symbols=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) symbolLimit = parsed;
    } else if (arg.startsWith("--user-id=")) {
      userId = arg.slice("--user-id=".length);
    } else if (arg.startsWith("--account-id=")) {
      accountId = arg.slice("--account-id=".length);
    } else if (!arg.startsWith("--")) {
      positional.push(arg);
    }
  }
  if (!userId && positional[0]) userId = positional[0];
  if (!accountId && positional[1]) accountId = positional[1];
  return { userId, accountId, intervalMs, symbolLimit, useV2Strategy, noRunner };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Entry point
// ─────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  loadWorkerEnv();
  const config = parseCliArgs(process.argv.slice(2));
  const renderer = new TerminalRenderer(process.stdout);
  const input = new TerminalInput(process.stdin);
  const dashboard = new Dashboard({ renderer, input, stdout: process.stdout, config });

  const handleSignal = (signal: string) => {
    process.stderr.write(`[runner-cli] received ${signal}, shutting down\n`);
    void dashboard.shutdown();
  };
  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  if (!process.stdout.isTTY) {
    process.stderr.write(
      `[runner-cli] stdout is not a TTY (${process.stdout.isTTY}); falling back to plain log mode.\n`,
    );
  }

  dashboard.start();

  // Keep the process alive even when the runner interval is unref'd.
  // Node exits when there are no pending handles, so we hold a no-op interval.
  const keepAlive = setInterval(() => undefined, 60_000);
  if (typeof keepAlive.unref === "function") keepAlive.unref();
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`[runner-cli] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}