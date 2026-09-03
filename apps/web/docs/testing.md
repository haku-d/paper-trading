# Testing Guide

## Automated Tests

Run focused tests while developing:

```powershell
pnpm --filter web test lib/validations/__tests__/schemas.test.ts
pnpm --filter web test app/api/v1/orders/route.test.ts lib/trading/__tests__/fill-engine.test.ts
pnpm --filter @paper-trading/mcp-server test
```

Run broader validation before shipping:

```powershell
pnpm --filter web test
pnpm --filter web type-check
pnpm --filter @paper-trading/mcp-server test
pnpm --filter @paper-trading/mcp-server build
```

## Order Lifecycle Coverage

The paper-order lifecycle is covered across API and service tests:

- `apps/web/app/api/v1/orders/route.test.ts` validates order creation, validation, buying-power checks, and fill-engine dispatch.
- `apps/web/lib/trading/__tests__/fill-engine.test.ts` validates fill execution, cash updates, fills, transactions, and position updates.
- `apps/web/app/api/v1/positions/route.test.ts` validates portfolio position reads after fills are reflected in storage.

## Manual E2E Smoke Test

Use this when a browser-backed Playwright suite is not running in CI:

1. Start dependencies with `docker compose up -d postgres`.
2. Run `pnpm --filter web db:push`.
3. Start the app with `pnpm --filter web dev`.
4. Register or sign in at `http://localhost:3000`.
5. Confirm a sandbox account exists from the account selector or account API.
6. Place a `BUY MARKET` order for a liquid symbol such as `AAPL`.
7. Confirm the order reaches `FILLED`.
8. Confirm `/portfolio` equity/cash changed and `/positions` includes the purchased symbol.

## Manual AI Analysis Smoke Test

Run this only with a user-owned OpenAI API key you are willing to use for API billing:

1. Confirm `ENCRYPTION_KEY` is configured locally.
2. Open `/settings/ai` after signing in.
3. Save an API key, optional model such as `gpt-4o-mini`, and optional OpenAI-compatible endpoint such as `https://api.openai.com/v1`.
4. Click **Test connection** and confirm the credential validates against the selected endpoint.
5. Open `/analysis?symbol=AAPL`.
6. Confirm quote, chart, recent news, and planner inputs render.
7. Adjust the planner values and click **Analyze**.
8. Confirm a structured result renders and includes the educational disclaimer.
9. Disconnect the credential from `/settings/ai` if the key was temporary.

Automating these flows with Playwright is the next step once deterministic seeded auth and test database lifecycle hooks are available.
