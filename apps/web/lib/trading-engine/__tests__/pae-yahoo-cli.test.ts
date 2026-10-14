import { describe, expect, it, vi } from "vitest";
import type { PaeYahooReport, PaeYahooRequest, PaeYahooSnapshot } from "../pae-yahoo-contracts";
import { runPaeYahooCli } from "../pae-yahoo-cli";
import { fetchPaeYahooSnapshots } from "../pae-yahoo-fetch";

function dependencies() {
  const snapshots: PaeYahooSnapshot[] = [{ symbol: "BB.TO", endpoint: "https://query1.finance.yahoo.com/v8/finance/chart/BB.TO", fetchedAt: 1780000010, responseSha256: "a".repeat(64), responseText: ' {"rows":[null]}\n' }];
  const clock = vi.fn(() => 1780000000123);
  const fetchSnapshots = vi.fn(async (_request: PaeYahooRequest) => snapshots);
  const buildReplay = vi.fn((request: PaeYahooRequest, input: readonly PaeYahooSnapshot[]): PaeYahooReport => ({
    version: "pae-yahoo-report.v1", status: "PROVISIONAL_YAHOO_CANDLE_REPLAY", researchOnly: true,
    executionAuthorized: false, promotionEligible: false, manualAuditCompleted: false,
    request, warnings: [], snapshots: [...input], exclusions: [], history: null, replay: null,
  }));
  return { clock, fetchSnapshots, buildReplay };
}
describe("Yahoo read-only CLI", () => {
  it("shows help without clock, transport, or adapter", async () => {
    const deps = dependencies();
    const result = await runPaeYahooCli(["--help"], deps);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("--symbols=");
    expect(result.stdout).toContain("pnpm exec tsx scripts/replay-pae-yahoo.ts");
    expect(result.stdout).toMatch(/unofficial Yahoo chart/i);
    expect(result.stdout).toMatch(/no API, schema, or availability guarantee/i);
    expect(result.stdout).toMatch(/informational/i);
    expect(result.stdout).toMatch(/redistribution/i);
    expect(deps.clock).not.toHaveBeenCalled();
    expect(deps.fetchSnapshots).not.toHaveBeenCalled();
    expect(deps.buildReplay).not.toHaveBeenCalled();
  });
  it.each([
    [], ["--days=30"], ["--symbols=bb.to"], ["--symbols=BB.TO,BB.TO"], ["--symbols=BB.TO,"],
    ["--symbols=BB.TO", "--days=61"], ["--symbols=BB.TO", "--days=1.5"],
    ["--symbols=BB.TO", "--mode=other"], ["--symbols=BB.TO", "--host=https://localhost"],
    ["--symbols=BB.TO", "--output=file"], ["--symbols=BB.TO", "--days=1", "--days=2"],
    ["--symbols=BB.TO", "--reconstruction-delay-seconds=3601"], ["--symbols=BB.TO", "--reconstruction-delay-seconds=NaN"],
    ["--symbols=BB.TO", "--reconstruction-delay-seconds="], ["--symbols=BB.TO", "secret positional"],
    ["--help", "--secret=private"], ["--symbols=^BB.TO"], ["--symbols=" + "A".repeat(62) + ".TO"],
  ].map((args) => ({ args })))("returns argument failure without I/O for $args", async ({ args }) => {
    const deps = dependencies();
    const result = await runPaeYahooCli(args, deps);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("private");
    expect(deps.fetchSnapshots).not.toHaveBeenCalled();
    expect(deps.clock).not.toHaveBeenCalled();
  });
  it("freezes the clock once, applies defaults, preserves exact snapshots and emits only JSON", async () => {
    const deps = dependencies();
    const result = await runPaeYahooCli(["--symbols=BB.TO,CNR.TO"], deps);
    expect(result.code).toBe(0);
    expect(deps.clock).toHaveBeenCalledTimes(1);
    expect(deps.fetchSnapshots).toHaveBeenCalledWith({ symbols: ["BB.TO", "CNR.TO"], days: 30, mode: "BOTH", asOf: 1780000000, reconstructionDelaySeconds: 1 });
    expect(JSON.parse(result.stdout).snapshots[0].responseText).toBe(' {"rows":[null]}\n');
    expect(result.stderr).toMatch(/unmeasured/i);
    expect(result.stderr).toMatch(/no usable sessions/i);
  });
  it("passes explicit bounded values without guessing symbols", async () => {
    const deps = dependencies();
    const result = await runPaeYahooCli(["--symbols=BRK-B.TO", "--days=60", "--mode=DELAYED", "--reconstruction-delay-seconds=0.5"], deps);
    expect(result.code).toBe(0);
    expect(deps.fetchSnapshots.mock.calls[0][0]).toMatchObject({ symbols: ["BRK-B.TO"], days: 60, mode: "DELAYED", reconstructionDelaySeconds: 0.5 });
  });
  it.each(["fetch", "schema"])("sanitizes %s failure and exits 2", async (stage) => {
    const deps = dependencies();
    if (stage === "fetch") deps.fetchSnapshots.mockRejectedValue(new Error("secret source"));
    else deps.buildReplay.mockImplementation(() => { throw new Error("secret row"); });
    const result = await runPaeYahooCli(["--symbols=BB.TO"], deps);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("secret");
  });
  it.each(["INVALID_OHLCV", "OUT_OF_ORDER_BAR", "INVALID_TIMESTAMP", "MISALIGNED_BAR", "NON_CONTINUOUS_BAR"])("retains the report and exits 2 for audited %s", async (code) => {
    const deps = dependencies();
    const build = deps.buildReplay.getMockImplementation()!;
    deps.buildReplay.mockImplementation((request, snapshots) => ({ ...build(request, snapshots), replay: { sessions: [{ audit: { issues: [{ code }] } }] } } as PaeYahooReport));
    const result = await runPaeYahooCli(["--symbols=BB.TO"], deps);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).replay.sessions[0].audit.issues[0].code).toBe(code);
  });
  it.each(["INVALID_OHLCV", "NULL_OHLCV", "ENDPOINT_MISMATCH", "TRADING_PERIOD_CONFLICT", "SESSION_ROW_LIMIT_EXCEEDED"])("retains %s malformation and exits 2 even with no replay sessions", async (reason) => {
    const deps = dependencies();
    const build = deps.buildReplay.getMockImplementation()!;
    deps.buildReplay.mockImplementation((request, snapshots) => ({ ...build(request, snapshots), exclusions: [{ symbol: "BB.TO", sessionDate: null, rowIndex: 0, timestamp: null, reason }] }));
    const result = await runPaeYahooCli(["--symbols=BB.TO"], deps);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).exclusions).toHaveLength(1);
  });
  it("composes the real bounded transport and default adapter using only a mocked fetch", async () => {
    const responseText = " " + JSON.stringify({ chart: { error: null, result: [{
      meta: { symbol: "BB.TO", currency: "CAD", exchangeName: "TOR", instrumentType: "EQUITY", exchangeTimezoneName: "America/Toronto", dataGranularity: "5m" },
      timestamp: [], indicators: { quote: [{ open: [], high: [], low: [], close: [], volume: [] }] },
    }] } }) + "\n";
    const fetch = vi.fn(async () => new Response(responseText));
    const result = await runPaeYahooCli(["--symbols=BB.TO", "--days=1"], {
      fetchSnapshots: (request) => fetchPaeYahooSnapshots(request, { fetch }),
    });
    expect(result.code).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.status).toBe("PROVISIONAL_YAHOO_CANDLE_REPLAY");
    expect(report.snapshots[0].responseText).toBe(responseText);
    expect(report.history).toBeNull();
    expect(report.replay).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([NaN, 0, 86400000, 1e23, Date.now() + 86400000])("rejects invalid request clock %s before transport", async (clock) => {
    const deps = dependencies();
    deps.clock.mockReturnValue(clock);
    expect((await runPaeYahooCli(["--symbols=BB.TO"], deps)).code).toBe(2);
    expect(deps.fetchSnapshots).not.toHaveBeenCalled();
  });
  it("does not treat missing bars alone as corruption", async () => {
    const deps = dependencies();
    const build = deps.buildReplay.getMockImplementation()!;
    deps.buildReplay.mockImplementation((request, snapshots) => ({ ...build(request, snapshots), replay: { sessions: [{ audit: { issues: [{ code: "MISSING_BAR" }] } }] } } as PaeYahooReport));
    expect((await runPaeYahooCli(["--symbols=BB.TO"], deps)).code).toBe(0);
  });
});
