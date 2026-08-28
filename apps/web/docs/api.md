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
- `GET /api/v1/market/ws?symbols=AAPL,MSFT` — WebSocket quote stream for Vercel Functions.
- `GET /api/v1/market/stream?symbols=AAPL,MSFT` — SSE fallback quote stream.

Symbols are trimmed, uppercased, length-limited, and rejected when they contain unsupported characters.

## Accounts

- `GET /api/v1/accounts`
- `POST /api/v1/accounts`
- `PATCH /api/v1/accounts/settings`
- `POST /api/v1/accounts/sandbox/reset`

## MCP Coverage

The MCP server maps tool calls to this API through `TRADING_API_URL` and `TRADING_API_KEY`. The API client and watchlist resolution behavior are covered with mock-fetch tests in `packages/mcp-server/src/index.test.ts`.
