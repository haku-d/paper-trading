import { beforeEach, describe, expect, it, vi } from "vitest";

async function loadServerModule() {
  vi.resetModules();
  process.env.TRADING_API_URL = "http://api.test/api/v1";
  process.env.TRADING_API_KEY = "test-key";
  return import("./index.js");
}

describe("MCP API client", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("sends bearer auth and JSON headers to the trading API", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { api } = await loadServerModule();
    await expect(api("/portfolio")).resolves.toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v1/portfolio",
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: "Bearer test-key",
          "content-type": "application/json",
        }),
      }),
    );
  });

  it("throws API error messages returned by the platform", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        json: vi.fn().mockResolvedValue({ error: "Invalid order" }),
      }),
    );

    const { api } = await loadServerModule();
    await expect(api("/orders", { method: "POST" })).rejects.toThrow(
      "Invalid order",
    );
  });
});

describe("resolveWatchlistId", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("resolves watchlists by exact ID or case-insensitive name", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          watchlists: [{ id: "wl-1", name: "Tech" }],
        }),
      }),
    );

    const { resolveWatchlistId } = await loadServerModule();

    await expect(resolveWatchlistId("wl-1")).resolves.toBe("wl-1");
    await expect(resolveWatchlistId("tech")).resolves.toBe("wl-1");
  });

  it("reports a missing watchlist clearly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ watchlists: [] }),
      }),
    );

    const { resolveWatchlistId } = await loadServerModule();

    await expect(resolveWatchlistId("missing")).rejects.toThrow(
      "Watchlist not found: missing",
    );
  });
});
