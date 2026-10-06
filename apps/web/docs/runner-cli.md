# Terminal Runner CLI

## Overview

The terminal runner CLI is an interactive three-panel terminal dashboard for
the autonomous trading runner. It runs the same scanner that the scheduled-task
worker runs, but in a foreground TTY session that surfaces live scanner output,
engine journal entries, and a command REPL for ad-hoc inspection.

It is **non-breaking**: nothing else changes. The existing headless worker is
unaffected — `pnpm worker` still runs `worker/index.ts`.

## Running the CLI

```bash
cd apps/web
pnpm runner:cli --user-id <userId> --account-id <accountId>
```

When `--user-id` and `--account-id` are provided, the autonomous runner starts
immediately. Otherwise the CLI opens in read-only mode and waits for the `run`
command.

### Optional flags

| Flag | Default | Description |
|---|---|---|
| `--interval=N` | `5000` | Scan interval in milliseconds. |
| `--symbols=N` | `10` | Symbol limit per scan tick. |
| `--v2` | off | Force the v2 strategy path (otherwise the dispatcher picks v1/v2 based on the active profile). |
| `--no-runner` | off | Open the dashboard without auto-starting the runner (read-only mode). |

Positional arguments are also accepted:

```bash
pnpm runner:cli <userId> <accountId> [--v2]
```

## Layout

The TTY renders:

```
┌──────────────────────────────────────┬─────────────────────────────────────────┐
│ LEFT  — scanned items                │ RIGHT — trading journals                │
│                                      │                                         │
│  time   symbol   outcome    detail   │  time   event            symbol  detail │
│  ...                                │  ...                                     │
├──────────────────────────────────────┴─────────────────────────────────────────┤
│ BOTTOM — Commands                                                         │
│  status: SCANNING / WAITING / PAUSED / ERRORED, scan/entry/reject counters │
│  available commands listed                                              │
│  > <your command here>                                                  │
└─────────────────────────────────────────────────────────────────────────┘
```

When `stdout` is not a TTY (e.g., piped to a file), the CLI logs each new
scan/journal entry to stdout in plain log format — no alternate-screen dance.

## Command reference

| Command | Description |
|---|---|
| `run [userId] [accountId] [--v2]` | Start the autonomous runner. |
| `scan [--symbol SYM] [--v2]` | Run a single scan tick (optionally for one symbol). |
| `journal [limit]` | Show the last N engine journal entries (default 50). |
| `reject [limit]` | Show recent rejected triggers (default 20). |
| `kill` | Show active engine kill switches. |
| `risk` | Show daily-loss and consecutive-loss monitor results. |
| `profile` | Show the active trading profile. |
| `regime` | Show the current market regime context (session summary). |
| `score [symbol]` | Show v2 score-context for a symbol. |
| `plan [symbol]` | Show the latest active v2 plan for a symbol. |
| `trades [limit]` | Show today's trade episodes (default 25). |
| `clear` | Clear the screen. |
| `help` | List available commands. |
| `q`, `quit`, `Ctrl-C` | Quit the CLI. |

When the input buffer is non-empty, `Ctrl-C` clears the buffer instead of
shutting down — handy for retype-and-retry.

## Lifecycle

- The runner uses `setInterval` with `interval.unref()` so it never blocks
  Node's exit on its own. A 1-minute no-op interval keeps Node running between
  the active runner/journal/counter timers.
- On `SIGINT`/`SIGTERM`/Ctrl-C the runner stops, the alternate screen exits,
  the cursor is restored, and `process.exit(0)` runs.
- Uncaught exceptions are reported to stderr with exit code `1`.

## Implementation: `apps/web/worker/runner-cli.ts`

Three classes plus a `main()` entry point:

- **`TerminalRenderer`** — ANSI escape sequences for cursor positioning,
  alternate-screen entry/exit, and panel drawing. Operates on any
  `NodeJS.WriteStream`.
- **`TerminalInput`** — wraps `process.stdin` in raw mode when available,
  emits `ctrl-c`/`enter`/`backspace`/`char`/`escape` events. Falls back to a
  no-op emitter when stdin is not a TTY.
- **`Dashboard`** — owns the rolling scan-result and journal-event buffers
  (capped at 1000 each), drives the 200ms render loop, polls
  `engineJournalEntry` every 2s for new rows, polls aggregate counts every 3s,
  and orchestrates the autonomous runner.

The command handlers live in `commandHandlers` and are pure functions of the
dashboard state plus their arguments; they return a `CommandResult` whose
`output` string is rendered in the bottom panel.

## Tests

`apps/web/worker/__tests__/runner-cli.test.ts` exercises:

- CLI argument parsing (`parseCliArgs`)
- Renderer + Input behavior in isolation
- Buffer capping and journal/scan event publishing
- Command handlers (`journal`, `reject`, `kill`, `risk`, `profile`, `plan`,
  `trades`, `help`) with mocked Prisma calls
- REPL flow (char / backspace / enter / Ctrl-C) against a fake stream
- Non-TTY plain log rendering

Run with:

```bash
cd apps/web
pnpm vitest run worker/__tests__/runner-cli.test.ts
```

## Why no new dependencies

The dashboard reuses only `process.stdout`, `process.stdin`, and
`process.argv`. ANSI escape sequences are stable for 40+ years, the render
loop runs ~5 times per second (well within stdout throughput), and the REPL
needs nothing more than raw-mode input handling — all built into Node.