# Deployment Guide

This project can run as a Vercel-hosted Next.js app with Supabase/Railway PostgreSQL, or as a containerized deployment using Docker Compose.

## Vercel + Supabase

1. Create a PostgreSQL database in Supabase or Railway.
2. Set the production `DATABASE_URL` in Vercel.
3. Set `AUTH_SECRET`, `AUTH_URL`, `POLYGON_API_KEY`, and optional SnapTrade variables.
4. Deploy the repository to Vercel with the root package manager set to pnpm.
5. Run Prisma migration against production from a trusted machine:

```powershell
$env:DATABASE_URL="postgresql://..."
pnpm --filter web db:deploy
```

6. Configure cron or a worker process for recurring alert/order-monitor jobs if those are not handled by request-time triggers.

## Railway

1. Create a PostgreSQL service.
2. Create a web service from this repository.
3. Use `pnpm install --frozen-lockfile && pnpm --filter web build` as the build command.
4. Use `pnpm --filter web start` as the start command.
5. Set the same environment variables listed for Vercel.

## Docker Compose

Use the production compose file when you want one host to run both the app and database. It builds a standalone Next.js runtime image without requiring database access at build time, waits for PostgreSQL, runs `prisma migrate deploy` in a one-shot `migrate` service, then starts the `web` service. The `migrate` service also runs `db:seed` when `ADMIN_PASSWORD` is set, which creates or updates the administrator account.

The `web` service does not publish a host port. It joins the external Docker network `worktraqserver_worktraq` (declared as `external: true`, so Compose attaches to the network that already exists on the host) alongside the Compose default network, which keeps the `postgres` service name resolvable. Traffic reaches the app only through the reverse proxy on that external network, so the network must exist before `up` and the proxy must know how to route the host in `VIRTUAL_HOST`.

```powershell
Copy-Item .env.production.example .env.production
# Edit .env.production before continuing.
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Required production values:

- `POSTGRES_PASSWORD`
- `DATABASE_URL` — use the Compose host name `postgres`, for example `postgresql://paper_trading:<password>@postgres:5432/paper_trading?schema=public`.
- `AUTH_SECRET`
- `AUTH_URL` — set this to the public origin, preferably HTTPS.
- `POLYGON_API_KEY`
- `VIRTUAL_HOST`, `LETSENCRYPT_HOST` — the public host served by the reverse proxy, for example `pt.thanhd.ca`.
- `LETSENCRYPT_EMAIL` — contact address used for the TLS certificate registration.

Optional values:

- `NEXT_PUBLIC_MARKET_STREAM_WS_URL` — optional first-choice market WebSocket URL. Clients try this URL first when set, then fall back to the same-origin WebSocket endpoint at `/api/v1/market/ws`, then to the SSE endpoint at `/api/v1/market/stream`.
- `SNAPTRADE_CLIENT_ID`, `SNAPTRADE_CONSUMER_KEY`, and `ENCRYPTION_KEY` — required only when live brokerage mode is enabled.
- `ADMIN_PASSWORD` — optional; when set, the `migrate` service seeds the administrator account (8–100 characters). `ADMIN_EMAIL` and `ADMIN_NAME` default to `admin@paper-trading.local` and `Administrator`.

Useful deployment commands:

```powershell
# Check the fully-rendered Compose config without starting containers.
docker compose -f docker-compose.prod.yml --env-file .env.production config

# Follow logs during startup and migration.
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f postgres migrate web

# Verify app health after startup, through the reverse proxy.
Invoke-RestMethod https://pt.thanhd.ca/api/health

# Stop containers without deleting the database volume.
docker compose -f docker-compose.prod.yml --env-file .env.production down
```

Before pointing production traffic at the host, confirm `web` is healthy and the app is reachable through the public `AUTH_URL`.

## MCP Server

Run MCP next to the deployed API when agent access is needed:

```powershell
$env:TRADING_API_URL="https://your-app.example.com/api/v1"
$env:TRADING_API_KEY="issued-api-key"
pnpm --filter @paper-trading/mcp-server start
```

Use `--transport http --port 3001` for Streamable HTTP deployments behind a private network or authenticated gateway.
