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
pnpm --filter web prisma migrate deploy
```

6. Configure cron or a worker process for recurring alert/order-monitor jobs if those are not handled by request-time triggers.

## Railway

1. Create a PostgreSQL service.
2. Create a web service from this repository.
3. Use `pnpm install --frozen-lockfile && pnpm --filter web build` as the build command.
4. Use `pnpm --filter web start` as the start command.
5. Set the same environment variables listed for Vercel.

## Docker Compose

Use the production compose file when you want one host to run both the app and database:

```powershell
Copy-Item .env.example .env.production
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Required production values:

- `DATABASE_URL`
- `POSTGRES_PASSWORD`
- `AUTH_SECRET`
- `AUTH_URL`
- `POLYGON_API_KEY`

## MCP Server

Run MCP next to the deployed API when agent access is needed:

```powershell
$env:TRADING_API_URL="https://your-app.example.com/api/v1"
$env:TRADING_API_KEY="issued-api-key"
pnpm --filter @paper-trading/mcp-server start
```

Use `--transport http --port 3001` for Streamable HTTP deployments behind a private network or authenticated gateway.
