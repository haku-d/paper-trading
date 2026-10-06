# Terminal Runner CLI — Implementation Plan

**Status:** 📝 Plan ready for review
**File to create:** `apps/web/worker/runner-cli.ts`
**Package script:** `"runner:cli": "tsx worker/runner-cli.ts"`

A terminal-based dashboard for the autonomous runner. Runs in three columns (top-left, top-right, bottom) using `process.stdout` directly — **no new dependencies required**. Output is fully polished via cursor positioning, ANSI color codes, and a render loop.

---

## Layout (ASCII mockup)

```
┌─────────────────────────────────────────────────┬─────────────────────────────────────────┐
│ LEFT  — Scanned items                           │ RIGHT — Trading journals                        │
│                                                  │                                              │
│ 14:32:05  ENTRY_CREATED  BTE.TO   score=87 band=A │ 14:32:05  TRADE_PLANNED  BTE.TO           │
│ 14:32:05  TRADE_PLANNED BTE.TO   +R0.5            │   profile=DEFAULT_TSX_INTRADAY.v2           │
│ 14:32:06  NO_SIGNAL     SHOP.TO  (bars invalid)   │   score=87 band=A regime=SUPPORTIVE        │
│ 14:32:06  QUALITY_REJ   SHOP.TO  (spread=22)      │   gap=NORMAL                                │
│ 14:32:10  BLOCKED       RY.TO    (kill switch)   │ 14:32:06  SIGNAL_REJECTED  SHOP.TO          │
│ 14:32:11  ENTRY_CREATED  CVE.TO   score=72 band=A │   reason=SPREAD_TOO_WIDE score=22 band=A │
│   └─ plan=plan:cve-...                           │ 14:32:06  ORDER_SUBMITTED  RY.TO            │
│                                                  │   orderType=LIMIT qty=125                  │
│ ─── listing ──                                    │                                              │
│ Watching: SHOP.TO BTE.TO RY.TO CVE.TO WCP.TO     │                                              │
│                                                  │                                              │
│ ⏳ waiting 2.3s   │  ⏸ paused    q=quit  r=rescan │ # counter=12   active=8   rejected=4     │
├──────────────────────────────────────────────────┴─────────────────────────────────────────────┤
│ BOTTOM — Helpers / Commands                                                                 │
│                                                                                                  │
│ > run [userId] [accountId] [--v2]                       Start the autonomous runner              │
│   • scan                                          Run a single scan tick (one symbol)     │
│   • journal                                       Show the journal of last 50 entries        │
│   • reject [limit]                                Show recent rejected triggers             │
│   • kill                                          Show active kill switches                 │
│   • risk                                          Show daily/consecutive loss monitors      │
│   • profile                                       Show active trading profile               │
│   • regime                                        Show market regime (SUPPORTIVE/NEUTRAL/HOSTILE) │
│   • score [symbol]                                Show v2 score components for a symbol     │
│   • plan [symbol]                                 Show v2 plan fields for a symbol           │
│   • trades                                        Show today's trade episodes                │
│   • clear                                         Clear the screen                            │
│   • help                                          Show this help                              │
│   • q / Ctrl-C                                    Quit the CLI                                 │
│                                                                                                  │
│ ─── last command output ──────────────────────────────────────────────────────────────────────│
│ $ run user-1 acct-1                                                                             │
│   ✓ runner started for user-1, accountId=acct-1 (v2 mode)                                   │
│   ✓ watchlist scanner interval=500ms, symbolLimit=10                                         │
│                                                                                                  │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## What each panel shows

### Top-LEFT panel (Scanned items)

A real-time stream of scanner tick outcomes (`NO_SIGNAL`, `ENTRY_CREATED`, `BLOCKED`, etc.) per symbol. One row per outcome. The most recent row is at the top. Scrolling: oldest entries fall off the bottom of the panel.

Columns: `time | outcome | score/quality | details`.

### Top-RIGHT panel (Trading journals)

Real-time stream of `engineJournal` events. One row per journal entry. Most recent at top.

Columns: `time | eventType | symbol | details (payload summary)`.

### BOTTOM panel (Helpers / Commands)

A command-driven REPL:

| Command | Description |
|---|---|
| `run [userId] [accountId] [--v2]` | Start the autonomous runner (the existing watchlist scanner). |
| `scan [userId] [accountId] [--v2] [--symbol=SYM]` | Run a single scan tick (or one specific symbol). |
| `journal [limit]` | Show the journal of last N entries (default 50). |
| `reject [limit]` | Show recent rejected triggers from the `RejectedTrigger` table. |
| `kill` | Show active kill switches (daily-loss + consecutive-loss). |
| `risk` | Show daily-loss + consecutive-loss monitor status. |
| `profile` | Show the active trading profile (v1 or v2). |
| `regime` | Show the current market regime classification. |
| `score [symbol]` | Show v2 score components for a symbol (momentum-score breakdown). |
| `plan [symbol]` | Show v2 plan fields for a symbol (if a plan exists). |
| `trades [limit]` | Show today's trade episodes (open + closed). |
| `clear` | Clear the screen. |
| `help` | Show this help. |
| `q`, `quit`, `Ctrl-C` | Quit the CLI. |

A status bar above the command input shows the runner's state:
```
⏳ waiting 2.3s   │  ⏸ paused    q=quit    # counter=12   active=8   rejected=4
```

State indicators:
- `⏳ waiting Ns` — between scans (waiting for the next interval).
- `🔄 scanning` — currently scanning.
- `⏸ paused` — runner paused via `pause` command.
- `✗ errored` — runner errored; the error message is shown.

---

## Implementation plan

### File: `apps/web/worker/runner-cli.ts`

```ts
// Outline only — full implementation follows.
import { runWatchlistScannerTick, ... } from "./watchlist-scanner";
import { runAutonomousChartSignalDispatcher } from "@/lib/trading-engine/v2-dispatcher";
import { ... } from "@/lib/trading-engine/...";
import { prisma } from "@/lib/db";

loadWorkerEnv();

class TerminalDashboard {
  private state: DashboardState;
  private renderer: TerminalRenderer;
  private input: TerminalInput;
  private commandExecutor: CommandExecutor;

  start(): void;
  stop(): void;

  onScanTick(result: ScanTickResult): void;     // pushes to LEFT panel
  onJournalEvent(event: JournalEvent): void;     // pushes to RIGHT panel
  onRunnerState(state: RunnerState): void;        // updates status bar
}

main().catch(...);
```

### Architecture

- **`TerminalRenderer`** — low-level ANSI cursor + clear + draw operations. Owns the three-panel layout math.
- **`TerminalInput`** — wraps `process.stdin` in raw mode (`process.stdin.setRawMode(true)`); emits `keypress` events to the input buffer. Supports backspace, history (up/down arrows), tab completion (optional).
- **`CommandExecutor`** — parses a command string and dispatches to the appropriate handler. Returns a `CommandResult` (the output string + any side effects).
- **`Dashboard`** — owns the rolling buffer of scan results and journal events. Drives the render loop (10 fps).

### Rendering

- Use `process.stdout` directly (no new dependencies).
- ANSI escape sequences for cursor positioning (`\x1b[<row>;<col>H`), color codes, and clear-line.
- On startup: save cursor, switch to alternate screen buffer, hide cursor, enter raw mode.
- On shutdown: restore cursor, exit alternate screen buffer, show cursor, exit raw mode.
- Re-render on every state change + every 200ms (idle refresh).
- Three panels:
  - Top-LEFT: `rows 1 to (height / 2 - 1)`, cols `1 to (width / 2 - 1)`
  - Top-RIGHT: `rows 1 to (height / 2 - 1)`, cols `(width / 2) to width`
  - BOTTOM: `rows (height / 2) to height`, cols `1 to width` (full width)
- Each top panel has a header row with column titles.

### Data sources

1. **Scan results (LEFT panel):**
   - `runWatchlistScannerTick(...)` already returns the symbol list, not the per-symbol result.
   - Wrap the call to invoke `runAutonomousChartSignalDispatcher` (or the v1 runner) per symbol.
   - Push each result into the LEFT panel buffer.

2. **Journal events (RIGHT panel):**
   - After each scan tick, query `engineJournalEntry` for the user/account since the last scan (using `occurredAt > lastPollAt`).
   - Push new entries into the RIGHT panel buffer.
   - Optionally subscribe to a notifier (out of scope for v1; query-on-pump is sufficient).

3. **Status bar:**
   - Updated by the runner's lifecycle callbacks (start/stop/scan/error).
   - Query counters (`# counter=12`) from `prisma.*.count()` periodically (every 5s).

### Command handlers

Each command is implemented as a `(args: string[]) => Promise<CommandResult>` function. Examples:

```ts
const handlers: Record<string, CommandHandler> = {
  run: async (args) => {
    const [userId, accountId] = args;
    const useV2 = args.includes("--v2");
    if (!userId || !accountId) {
      return { output: "Usage: run <userId> <accountId> [--v2]" };
    }
    runner.start({ userId, accountId, useV2Strategy: useV2 });
    return { output: `✓ runner started for ${userId}, accountId=${accountId}${useV2 ? " (v2 mode)" : ""}` };
  },
  journal: async (args) => {
    const limit = parseInt(args[0] ?? "50", 10);
    const entries = await prisma.engineJournalEntry.findMany({
      orderBy: { occurredAt: "desc" },
      take: limit,
    });
    return { output: formatJournal(entries) };
  },
  // ...
};
```

### Lifecycle

1. Parse `process.argv`:
   - `[userId, accountId]` — positional, optional. If provided, auto-start.
   - `--v2` — enable v2 strategy path.
   - `--interval=N` — scan interval in ms (default 5000).
   - `--symbols=N` — symbol limit per scan (default 10).
   - `--no-runner` — start the dashboard without the autonomous runner (read-only mode).

2. On `Ctrl-C` / `q`:
   - Stop the runner.
   - Restore terminal.
   - `process.exit(0)`.

3. On uncaught error:
   - Stop the runner.
   - Restore terminal.
   - Print the error.
   - `process.exit(1)`.

---

## Code structure (skeleton)

```ts
// ─── Terminal renderer ────────────────────────────────────────────────

class TerminalRenderer {
  constructor(private readonly stdout: NodeJS.WriteStream) {}

  enterAlternateScreen(): void {
    this.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
  }

  exitAlternateScreen(): void {
    this.stdout.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
  }

  clear(): void {
    this.stdout.write("\x1b[2J\x1b[H");
  }

  moveTo(row: number, col: number): void {
    this.stdout.write(`\x1b[${row};${col}H`);
  }

  write(text: string): void {
    this.stdout.write(text);
  }

  /** Draw a panel that occupies (rowStart, colStart) to (rowEnd, colEnd). */
  drawPanel(
    rowStart: number,
    colStart: number,
    rowEnd: number,
    colEnd: number,
    title: string,
    lines: ReadonlyArray<string>,
  ): void {
    // Border + title + lines.
  }
}

// ─── Input handler ────────────────────────────────────────────────────

class TerminalInput extends EventEmitter {
  constructor(private readonly stdin: NodeJS.ReadStream) {
    super();
    stdin.setRawMode(true);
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
          // ANSI escape sequence (e.g., arrow keys) — ignored for v1.
        } else if (ch.charCodeAt(0) >= 32) {
          this.emit("char", ch);
        }
      }
    });
  }
}

// ─── Dashboard state ───────────────────────────────────────────────────

type DashboardState = {
  // Runner state
  runnerState: "idle" | "scanning" | "waiting" | "paused" | "errored";
  userId: string | null;
  accountId: string | null;
  useV2Strategy: boolean;
  intervalMs: number;
  symbolLimit: number;

  // Counters
  totalScans: number;
  totalRejections: number;
  totalEntries: number;
  lastError: string | null;

  // Buffers (most recent first)
  private scanBuffer: ScanResult[];   // bounded to 1000
  private journalBuffer: JournalEvent[];  // bounded to 1000

  // Input
  commandBuffer: string;
  commandOutput: string;  // output of the last command
};

// ─── Command executor ─────────────────────────────────────────────────

type CommandResult = { output: string };

const handlers: Record<string, CommandHandler> = {
  run: ..., journal: ..., reject: ..., kill: ..., ...
};

// ─── Main loop ────────────────────────────────────────────────────────

async function main() {
  const renderer = new TerminalRenderer(process.stdout);
  const input = new TerminalInput(process.stdin);
  const dashboard = new Dashboard(renderer, input);

  renderer.enterAlternateScreen();
  dashboard.render();

  input.on("ctrl-c", () => dashboard.stop());
  input.on("char", (ch) => { /* append to command buffer */ });
  input.on("enter", () => dashboard.executeCommand());
  input.on("backspace", () => { /* delete last char */ });

  // Start the runner.
  dashboard.startRunner({ userId, accountId, useV2Strategy, intervalMs, symbolLimit });

  // Re-render loop (200ms idle).
  setInterval(() => dashboard.render(), 200);
}
```

---

## Edge cases

1. **TTY check**: If `process.stdout.isTTY` is `false` (e.g., piped output), fall back to plain `console.log` output. The full dashboard only works in a TTY.
2. **Resize handling**: Listen for `process.stdout.on('resize')` and re-layout the three panels. Recompute row/col boundaries on resize.
3. **Non-TTY input**: If `process.stdin.isTTY` is `false`, disable interactive input. Only programmatic commands work (e.g., a test could pipe commands).
4. **Slow command execution**: Commands like `journal` may take a few seconds. Show a `working...` indicator in the status bar while the command is running.
5. **Large buffers**: Cap the buffer at 1000 entries; older entries fall off automatically.
6. **Runner errors**: Catch and display in the bottom panel's last-command-output area.

---

## Implementation steps

1. **Skeleton**: write `runner-cli.ts` with the TerminalRenderer + TerminalInput + Dashboard classes (no-op render). Wire `process.argv` parsing.
2. **LEFT panel**: implement scan-tick buffer + render. Wire to `runWatchlistScannerTick` + per-symbol `runAutonomousChartSignalDispatcher`.
3. **RIGHT panel**: implement journal-event buffer + render. Wire to `prisma.engineJournalEntry.findMany` polling (every 2s).
4. **BOTTOM panel**: implement command input + REPL. Implement the command handlers.
5. **Status bar**: implement runner state machine + counters.
6. **Lifecycle**: handle startup, shutdown, Ctrl-C, errors.
7. **Tests**: write `runner-cli.test.ts` with non-TTY inputs/outputs (mocked stdout/stdin).
8. **Documentation**: add a section to `apps/web/docs/...` (or `tasks/`) explaining how to run the CLI.

### Estimated size

- `runner-cli.ts`: ~500 lines (renderer + input + dashboard + commands + main)
- `runner-cli.test.ts`: ~150 lines (10 tests, mostly verifying non-TTY path)
- Total: ~650 lines, 1 new file, 1 new package script, 0 new dependencies

### Estimated time

- Step 1 (skeleton): 1–2 hours
- Step 2 (LEFT panel): 2–3 hours
- Step 3 (RIGHT panel): 2 hours (mostly reusing existing patterns)
- Step 4 (BOTTOM panel): 3–4 hours (most complex; command parsing + REPL)
- Step 5 (status bar): 1 hour
- Step 6 (lifecycle): 1 hour
- Step 7 (tests): 2–3 hours
- Step 8 (docs): 30 min
- **Total: ~12–15 hours** (1–2 days)

---

## Verification

After implementing:

```bash
# 1. Run in a TTY
cd apps/web
pnpm runner:cli --user-id user-1 --account-id acct-1

# 2. Verify the three-panel layout renders correctly
# 3. Verify the REPL responds to commands (run, journal, reject, kill, risk, profile, regime, score, plan, trades, clear, help, q)
# 4. Verify Ctrl-C exits cleanly
# 5. Verify the runner correctly dispatches v1 vs v2 based on --v2 flag
```

The CLI is **non-breaking** — no other code path is affected. Existing `pnpm worker` still runs the headless worker.

---

## Why no new dependencies

- `process.stdout`, `process.stdin`, `process.argv` cover everything we need.
- ANSI escape sequences are stable for 40+ years.
- The dashboard renders ~10 times per second, well within Node.js's stdout throughput.
- No npm install required.
- No dependency upgrade risk.

For a fancier experience (mouse, color themes, etc.), we could later add `blessed` or `ink`, but those are explicit non-goals for this CLI.