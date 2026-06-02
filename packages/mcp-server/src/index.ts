import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

const cwd = process.cwd();
const repoRoot = path.resolve(cwd, "..", "..");
for (const base of [repoRoot, cwd]) {
  loadEnvFile(path.join(base, ".env.local"));
  loadEnvFile(path.join(base, ".env"));
}

const apiBaseUrl = process.env.TRADING_API_URL ?? "http://localhost:3000/api/v1";
const apiKey = process.env.TRADING_API_KEY ?? "";
const httpPort = Number(getArg("--port") ?? process.env.MCP_HTTP_PORT ?? "3001");
const transportMode = getArg("--transport") ?? "stdio";
const host = process.env.MCP_HTTP_HOST ?? "127.0.0.1";

function getArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function asResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent:
      typeof data === "object" && data !== null ? (data as Record<string, unknown>) : { value: data },
  };
}

function asError(err: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: err instanceof Error ? err.message : "Unknown error",
      },
    ],
  };
}

export async function api(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      ...(init?.headers ?? {}),
    },
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof json === "object" && json && "error" in json
        ? String((json as { error: unknown }).error)
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return json;
}

export async function resolveWatchlistId(idOrName: string): Promise<string> {
  const data = await api("/watchlists");
  const watchlists = (data as { watchlists?: Array<{ id: string; name: string }> }).watchlists ?? [];
  const byId = watchlists.find((w) => w.id === idOrName);
  if (byId) return byId.id;
  const byName = watchlists.find((w) => w.name.toLowerCase() === idOrName.toLowerCase());
  if (byName) return byName.id;
  throw new Error(`Watchlist not found: ${idOrName}`);
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "paper-trader", version: "0.0.0" });

  // Account & portfolio
  server.registerTool("get_account", {
    description: "Get account balance, equity, and buying power",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      return asResult(await api("/portfolio"));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_portfolio", {
    description: "Get current positions and portfolio metrics",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      const [portfolio, positions] = await Promise.all([api("/portfolio"), api("/positions")]);
      return asResult({ portfolio, positions });
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_portfolio_history", {
    description: "Get portfolio equity history over time",
    inputSchema: { period: z.enum(["1D", "1W", "1M", "1Y"]).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ period }) => {
    try {
      const mapped = period?.toLowerCase() ?? "1m";
      return asResult(await api(`/portfolio/history?period=${mapped}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_transactions", {
    description: "Get recent transaction ledger entries",
    inputSchema: { limit: z.number().int().positive().max(200).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ limit }) => {
    try {
      const qs = limit ? `?limit=${limit}` : "";
      return asResult(await api(`/transactions${qs}`));
    } catch (err) {
      return asError(err);
    }
  });

  // Orders
  server.registerTool("place_order", {
    description: "Place a new order",
    inputSchema: {
      symbol: z.string(),
      side: z.enum(["BUY", "SELL", "SELL_SHORT", "BUY_TO_COVER"]),
      type: z.enum(["MARKET", "LIMIT", "STOP", "STOP_LIMIT", "TRAILING_STOP"]),
      qty: z.number().positive().optional(),
      notional: z.number().positive().optional(),
      limit_price: z.number().positive().optional(),
      stop_price: z.number().positive().optional(),
      time_in_force: z.enum(["DAY", "GTC", "IOC", "FOK"]).optional(),
      extended_hours: z.boolean().optional(),
    },
    annotations: { destructiveHint: true },
  }, async (input) => {
    try {
      return asResult(await api("/orders", { method: "POST", body: JSON.stringify(input) }));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_order", {
    description: "Fetch order details by ID",
    inputSchema: { order_id: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ order_id }) => {
    try {
      const [order, fills] = await Promise.all([api(`/orders/${order_id}`), api(`/orders/${order_id}/fills`)]);
      return asResult({ order, fills });
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_orders", {
    description: "List orders with optional filters",
    inputSchema: {
      status: z.enum(["open", "filled", "all"]).optional(),
      symbol: z.string().optional(),
      limit: z.number().int().positive().max(200).optional(),
    },
    annotations: { readOnlyHint: true },
  }, async ({ status, symbol, limit }) => {
    try {
      const params = new URLSearchParams();
      if (status && status !== "all") params.set("status", status);
      if (symbol) params.set("symbol", symbol);
      if (limit) params.set("limit", String(limit));
      return asResult(await api(`/orders${params.size ? `?${params.toString()}` : ""}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("cancel_order", {
    description: "Cancel one order by ID",
    inputSchema: { order_id: z.string() },
    annotations: { destructiveHint: true },
  }, async ({ order_id }) => {
    try {
      return asResult(await api(`/orders/${order_id}`, { method: "DELETE" }));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("cancel_all_orders", {
    description: "Cancel all open orders",
    inputSchema: { symbol: z.string().optional() },
    annotations: { destructiveHint: true },
  }, async ({ symbol }) => {
    try {
      return asResult(await api(`/orders${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ""}`, { method: "DELETE" }));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("replace_order", {
    description: "Modify an existing open order",
    inputSchema: {
      order_id: z.string(),
      qty: z.number().positive().optional(),
      limit_price: z.number().positive().optional(),
      stop_price: z.number().positive().optional(),
      time_in_force: z.enum(["DAY", "GTC", "IOC", "FOK"]).optional(),
    },
    annotations: { destructiveHint: true },
  }, async ({ order_id, ...patch }) => {
    try {
      return asResult(await api(`/orders/${order_id}`, { method: "PATCH", body: JSON.stringify(patch) }));
    } catch (err) {
      return asError(err);
    }
  });

  // Market data
  server.registerTool("get_quote", {
    description: "Get latest quote for a symbol",
    inputSchema: { symbol: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ symbol }) => {
    try {
      return asResult(await api(`/market/quotes?symbols=${encodeURIComponent(symbol)}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_quotes", {
    description: "Get latest quotes for multiple symbols",
    inputSchema: { symbols: z.array(z.string()).max(50) },
    annotations: { readOnlyHint: true },
  }, async ({ symbols }) => {
    try {
      return asResult(await api(`/market/quotes?symbols=${encodeURIComponent(symbols.join(","))}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_bars", {
    description: "Get OHLCV bars for a symbol",
    inputSchema: {
      symbol: z.string(),
      timeframe: z.string().optional(),
      range: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  }, async ({ symbol, timeframe, range }) => {
    try {
      const params = new URLSearchParams();
      if (timeframe) params.set("interval", timeframe);
      if (range) params.set("range", range);
      return asResult(await api(`/market/bars/${encodeURIComponent(symbol)}${params.size ? `?${params.toString()}` : ""}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_snapshot", {
    description: "Get a full market snapshot for a symbol",
    inputSchema: { symbol: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ symbol }) => {
    try {
      return asResult(await api(`/market/snapshot/${encodeURIComponent(symbol)}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("search_symbols", {
    description: "Search symbols by query",
    inputSchema: { query: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ query }) => {
    try {
      return asResult(await api(`/market/search?q=${encodeURIComponent(query)}`));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_market_clock", {
    description: "Get current market open/closed status",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      return asResult(await api("/market/clock"));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("get_news", {
    description: "Get recent news for a symbol",
    inputSchema: { symbol: z.string(), limit: z.number().int().positive().max(50).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ symbol, limit }) => {
    try {
      const qs = new URLSearchParams({ symbol });
      if (limit) qs.set("limit", String(limit));
      return asResult(await api(`/market/news?${qs.toString()}`));
    } catch (err) {
      return asError(err);
    }
  });

  // Watchlists
  server.registerTool("get_watchlists", {
    description: "List all watchlists",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      return asResult(await api("/watchlists"));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("add_to_watchlist", {
    description: "Add a symbol to a watchlist by ID or name",
    inputSchema: { watchlist_id: z.string().optional(), name: z.string().optional(), symbol: z.string() },
    annotations: { destructiveHint: true },
  }, async ({ watchlist_id, name, symbol }) => {
    try {
      const watchlistRef = watchlist_id ?? name;
      if (!watchlistRef) throw new Error("watchlist_id or name is required");
      const watchlistId = await resolveWatchlistId(watchlistRef);
      return asResult(await api(`/watchlists/${watchlistId}/symbols`, { method: "POST", body: JSON.stringify({ symbol }) }));
    } catch (err) {
      return asError(err);
    }
  });

  server.registerTool("remove_from_watchlist", {
    description: "Remove a symbol from a watchlist",
    inputSchema: { watchlist_id: z.string(), symbol: z.string() },
    annotations: { destructiveHint: true },
  }, async ({ watchlist_id, symbol }) => {
    try {
      return asResult(await api(`/watchlists/${watchlist_id}/symbols/${encodeURIComponent(symbol)}`, { method: "DELETE" }));
    } catch (err) {
      return asError(err);
    }
  });

  return server;
}

async function startStdio() {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function startHttp() {
  const app = createMcpExpressApp({ host });
  const transports: Record<string, StreamableHTTPServerTransport> = {};

  app.post("/mcp", async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    try {
      let transport: StreamableHTTPServerTransport;

      if (sessionId && transports[sessionId]) {
        transport = transports[sessionId];
      } else if (!sessionId && isInitializeRequest(req.body)) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (newSessionId) => {
            transports[newSessionId] = transport;
          },
        });

        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid) delete transports[sid];
        };

        const server = buildServer();
        await server.connect(transport);
      } else {
        res.status(400).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Bad Request: No valid session ID provided" },
          id: null,
        });
        return;
      }

      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
      console.error("[mcp-http] POST /mcp failed:", error);
    }
  });

  app.get("/mcp", async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports[sessionId]) {
      res.status(400).send("Invalid or missing session ID");
      return;
    }
    await transports[sessionId].handleRequest(req, res);
  });

  app.delete("/mcp", async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports[sessionId]) {
      res.status(400).send("Invalid or missing session ID");
      return;
    }
    await transports[sessionId].handleRequest(req, res);
  });

  app.listen(httpPort, host, () => {
    console.log(`MCP Streamable HTTP listening on http://${host}:${httpPort}/mcp`);
  });
}

export async function main() {
  if (!apiKey) {
    console.error("TRADING_API_KEY is required");
    process.exit(1);
  }

  if (transportMode === "http") {
    await startHttp();
  } else {
    await startStdio();
  }
}

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entrypoint && fileURLToPath(import.meta.url) === entrypoint) {
  await main();
}
