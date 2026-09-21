# API Documentation

The REST API is served under `/api/v1`. Request bodies are validated with Zod schemas in `apps/web/lib/validations`, and mutation endpoints are rate-limited by authenticated user or source IP.

## Authentication

- Browser sessions use Auth.js session cookies.
- Programmatic access uses `Authorization: Bearer <api-key>`.
- API keys are managed from `/settings/api-keys`.

## Orders

### `GET /api/v1/orders`

Lists orders for the active account.

Query parameters:

- `status` — `open`, `filled`, or omitted for all.
- `symbol` — optional ticker symbol.
- `limit` — max records to return.

### `POST /api/v1/orders`

Places a paper-trading order and dispatches the fill engine.

Body:

```json
{
  "symbol": "AAPL",
  "side": "BUY",
  "type": "MARKET",
  "qty": 1,
  "time_in_force": "DAY",
  "extended_hours": false
}
```

### `PATCH /api/v1/orders/{id}`

Replaces mutable fields on an open order.

### `DELETE /api/v1/orders/{id}`

Cancels one open order.

### `DELETE /api/v1/orders`

Cancels all open orders, optionally filtered by `symbol`.

## Portfolio

### `GET /api/v1/portfolio`

Returns equity, cash, market value, daily P&L, unrealized P&L, and buying power.

### `GET /api/v1/portfolio/history`

Returns equity snapshots. `period` supports `1d`, `1w`, `1m`, `3m`, `1y`, and `all`.

## Positions

### `GET /api/v1/positions`

Returns positions enriched with current quote data when available.

### `GET /api/v1/positions/{symbol}`

Returns one position by symbol.

## Watchlists

### `GET /api/v1/watchlists`

Lists watchlists and symbols.

### `POST /api/v1/watchlists`

Creates a watchlist.

### `PATCH /api/v1/watchlists/{id}`

Renames a watchlist.

### `DELETE /api/v1/watchlists/{id}`

Deletes a watchlist.

### `POST /api/v1/watchlists/{id}/symbols`

Adds a symbol.

### `DELETE /api/v1/watchlists/{id}/symbols/{symbol}`

Removes a symbol.

## Alerts

### `GET /api/v1/alerts`

Lists price alerts.

### `POST /api/v1/alerts`

Creates a price alert.

Body:

```json
{
  "symbol": "TSLA",
  "condition": "ABOVE",
  "threshold": 250,
  "note": "Breakout watch"
}
```

### `PATCH /api/v1/alerts/{id}`

Updates alert trigger state.

### `DELETE /api/v1/alerts/{id}`

Deletes an alert.

## Market Data

- `GET /api/v1/market/quotes?symbols=AAPL,MSFT`
- `GET /api/v1/market/snapshot/{symbol}`
- `GET /api/v1/market/bars/{symbol}`
- `GET /api/v1/market/news?symbol=AAPL`
- `GET /api/v1/market/search?q=apple`
- `GET /api/v1/market/clock`
- `GET /api/v1/market/ws?symbols=AAPL,MSFT[&intervals=1m,5m]` — WebSocket quote (and optional bar) stream for Vercel Functions. Subscribe messages may include `intervals` to switch bar aggregation.
- `GET /api/v1/market/stream?symbols=AAPL,MSFT[&intervals=1m,5m]` — SSE fallback quote (and optional bar) stream. When `intervals` is provided the server pushes aggregated bar updates of type `bar` alongside each `quote` event.
- The server emits two message types on the streams:
  - `{ "type": "quote", "data": <Quote> }` — always
  - `{ "type": "bar",   "data": { symbol, interval, bar, isNew } }` — when `intervals` is subscribed
- The browser `useMarketStream` hook (`direct: true`) bypasses the server WS and connects straight to `NEXT_PUBLIC_MARKET_STREAM_WS_URL` for real-time pricing ticks; combined with `intervals`, the hook runs `BarAggregator` in the browser to fold ticks into bars. `CandlestickChart` uses this mode once initial REST bars have loaded, so the trailing bar ticks update without waiting for the server's 15 s quote poll.

Symbols are trimmed, uppercased, length-limited, and rejected when they contain unsupported characters.

## AI Analysis

### `GET /api/v1/ai/credentials`

Returns sanitized per-user AI provider connection status. Raw API keys and encrypted key material are never returned.

### `POST /api/v1/ai/credentials/openai`

Saves or replaces the current user's OpenAI-compatible API credential. The key is encrypted at rest. The optional `apiBaseUrl` defaults to `https://api.openai.com/v1` and must be an HTTPS public endpoint.

Body:

```json
{
  "apiKey": "sk-...",
  "model": "gpt-4o-mini",
  "apiBaseUrl": "https://api.openai.com/v1"
}
```

### `POST /api/v1/ai/credentials/openai/test`

Validates the current user's stored OpenAI-compatible credential against the selected/default model and API endpoint, then updates `lastValidatedAt` on success.

### `DELETE /api/v1/ai/credentials/openai`

Disconnects the current user's OpenAI credential.

### `POST /api/v1/analysis/analyze`

Fetches quote, bars, and news server-side, applies context caps, decrypts the current user's OpenAI credential, and returns a structured educational analysis.

Body:

```json
{
  "symbol": "AAPL",
  "range": "1y",
  "interval": "1d",
  "planner": {
    "direction": "long",
    "entryPrice": 200,
    "targetProfitPercent": 10,
    "maxLossPercent": 5,
    "targetPrice": 220,
    "stopLossPrice": 190,
    "riskRewardRatio": 2
  }
}
```

If the user has not connected OpenAI, the route returns `403` with `code: "AI_CREDENTIAL_REQUIRED"` and `settingsUrl: "/settings/ai"`.

See `apps/web/docs/ai-analysis.md` for setup, billing, and safety guidance.

## Accounts

- `GET /api/v1/accounts`
- `POST /api/v1/accounts`
- `PATCH /api/v1/accounts/settings`
- `POST /api/v1/accounts/sandbox/reset`

## MCP Coverage

The MCP server maps tool calls to this API through `TRADING_API_URL` and `TRADING_API_KEY`. The API client and watchlist resolution behavior are covered with mock-fetch tests in `packages/mcp-server/src/index.test.ts`.
