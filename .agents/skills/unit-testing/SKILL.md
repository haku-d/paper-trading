---
name: unit-testing
description: >
  Step-by-step instructions for adding unit tests to any module in this
  codebase (apps/web). Covers tooling bootstrap, the three test categories
  (service classes, API route handlers, pure validators), mock patterns for
  every shared dependency (prisma, marketDataService, auth), fixture factories,
  and file conventions. Read this before writing a single test.
---

# Unit Testing Skill

## Quick Reference

| What you're testing | Auth mock needed | Prisma mock needed | Market-data mock needed |
|---|---|---|---|
| `lib/trading/*.ts` | No | Yes | Sometimes |
| `lib/market-data/*.ts` | No | Yes (cache) | Yes (yahoo) |
| `lib/auth/request-auth.ts` | Yes (`@/auth`) | Yes | No |
| `app/api/v1/**/route.ts` | Yes | Yes | Sometimes |
| `lib/validations/*.ts` | No | No | No |

---

## 1. One-time Tooling Bootstrap

> Run once per app. Skip if `vitest` is already in `apps/web/package.json`.

### 1a. Install dev dependencies

```bash
cd apps/web
pnpm add -D vitest @vitest/coverage-v8 vite-tsconfig-paths
```

### 1b. Create `apps/web/vitest.config.ts`

```ts
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    globals: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      exclude: [
        "node_modules/**",
        ".next/**",
        "prisma/**",
        "**/*.d.ts",
        "**/types.ts",
      ],
    },
  },
});
```

`tsconfigPaths()` resolves the `@/*` alias defined in `tsconfig.json` so
tests can import `@/lib/db` the same way source files do.

### 1c. Add scripts to `apps/web/package.json`

```json
"test":          "vitest run",
"test:watch":    "vitest",
"test:coverage": "vitest run --coverage"
```

---

## 2. File & Directory Conventions

```
apps/web/
└── lib/
│   └── trading/
│       ├── fill-engine.ts
│       └── __tests__/
│           └── fill-engine.test.ts   ← co-located __tests__ folder
└── app/
    └── api/v1/orders/
        ├── route.ts
        └── __tests__/
            └── route.test.ts
```

**Rules:**
- Place test files in a `__tests__/` folder _adjacent_ to the source file.
- File name mirrors the source: `fill-engine.ts` → `fill-engine.test.ts`.
- Use `.test.ts` (not `.spec.ts`) to stay consistent.

---

## 3. The Three Test Categories

### Category A — Service Classes (`lib/**/*.ts`)

These are plain TypeScript classes or functions that import `prisma` and/or
`marketDataService`. They have no HTTP layer.

**Pattern:**
1. Mock `@/lib/db` and `@/lib/market-data/market-data-service` at the top.
2. Call public methods directly.
3. Assert the right mock functions were called with the right arguments.

### Category B — API Route Handlers (`app/api/v1/**/route.ts`)

These are Next.js App Router handlers exported as `GET`, `POST`, etc.
They always call `authenticateRequest`, then prisma, and sometimes services.

**Pattern:**
1. Mock `@/lib/auth/request-auth`, `@/lib/db`, and any services used.
2. Construct a real `Request` object using `new Request(...)`.
3. Call the exported handler (`GET(req)`, `POST(req, ctx)`, etc.) directly.
4. `await response.json()` to read the body.

### Category C — Pure Validators (`lib/validations/*.ts`)

These are Zod schemas with no I/O. No mocking needed.

**Pattern:** Call `Schema.safeParse(input)` and assert `.success` and `.error`.

---

## 4. Mock Patterns

### 4a. Mocking `prisma`

`prisma` is a singleton exported from `@/lib/db`. Mock the entire module.

```ts
// At the top of every test file that touches prisma
import { vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    order:          { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(),
                      create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    fill:           { create: vi.fn() },
    position:       { findUnique: vi.fn(), findMany: vi.fn(),
                      create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    account:        { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    transaction:    { create: vi.fn() },
    equitySnapshot: { create: vi.fn() },
    quoteCache:     { findUnique: vi.fn(), upsert: vi.fn() },
    watchlist:      { findMany: vi.fn(), findUnique: vi.fn(),
                      create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    watchlistItem:  { create: vi.fn(), delete: vi.fn(), findUnique: vi.fn() },
    apiKey:         { findFirst: vi.fn(), update: vi.fn() },
  },
}));

// Retrieve the mock handle for configuration in tests
import { prisma } from "@/lib/db";
const prismaMock = vi.mocked(prisma);

beforeEach(() => vi.clearAllMocks());
```

Only include the Prisma models actually used by the file under test —
keeping the mock minimal avoids noise.

#### The `$transaction` pattern

`prisma.$transaction(callback)` passes a `tx` object to the callback.
The mock must execute the callback and forward the same mock handles:

```ts
// In beforeEach (or at describe scope):
prismaMock.$transaction.mockImplementation(async (cb) => {
  return cb({
    fill:           prismaMock.fill,
    order:          prismaMock.order,
    position:       prismaMock.position,
    account:        prismaMock.account,
    transaction:    prismaMock.transaction,
    equitySnapshot: prismaMock.equitySnapshot,
  });
});
```

This means every call inside the transaction (e.g. `tx.fill.create(...)`)
hits the same spy, so you can assert on it normally.

---

### 4b. Mocking `marketDataService`

```ts
vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote:  vi.fn(),
    getQuotes: vi.fn(),
  },
}));

import { marketDataService } from "@/lib/market-data/market-data-service";
const mdsM = vi.mocked(marketDataService);
```

---

### 4c. Mocking Auth (API route tests)

`authenticateRequest` in `@/lib/auth/request-auth` is the single auth gate.
Mock the whole module for API route tests:

```ts
vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
const authMock = vi.mocked(authenticateRequest);

// Authenticated user (most tests)
authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read", "sandbox:write"], mode: "session" });

// Unauthenticated (tests for 401 path)
authMock.mockResolvedValue(null);
```

---

### 4d. Mocking Time (ET-sensitive code)

`expireDayOrders` and `isMarketHours` use `new Date()` internally.
Use Vitest's fake timers to control the clock:

```ts
import { vi, afterEach } from "vitest";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// Set clock to 4:05 PM ET on a weekday.
// Use a UTC equivalent of that ET time (ET = UTC-4 in EDT, UTC-5 in EST).
// 2024-06-15 is a Saturday — use a weekday like 2024-06-11 (Tuesday).
// 16:05 ET (EDT, UTC-4) = 20:05 UTC
vi.setSystemTime(new Date("2024-06-11T20:05:00.000Z"));
```

> **Why UTC offset math is needed:** The code calls
> `toLocaleString("en-US", { timeZone: "America/New_York" })` and then
> `new Date(etStr)`, so it reads the real system clock converted to ET.
> Setting the system clock to the correct UTC equivalent is the only
> reliable way to control what ET time the code sees.

---

## 5. Fixture Factories

Define typed factory functions at the top of test files (or in a shared
`__tests__/fixtures.ts`). Always use `Decimal` for money/quantity fields
to match what Prisma returns.

```ts
import { Decimal } from "@prisma/client/runtime/library";
import type { Account, Order, Position } from "@prisma/client";

export function makeAccount(overrides?: Partial<Account>): Account {
  return {
    id: "acct-1",
    userId: "user-1",
    mode: "SANDBOX",
    name: "Test Sandbox",
    currency: "USD",
    cashBalance:    new Decimal("100000.0000"),
    initialBalance: new Decimal("100000.0000"),
    slippageBps: 5,
    active: true,
    snapTradeCxnId: null,
    externalAcctId: null,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
    ...overrides,
  };
}

export function makeOrder(overrides?: Partial<Order>): Order {
  return {
    id: "ord-1",
    accountId: "acct-1",
    clientOrderId: "client-ord-1",
    externalOrderId: null,
    symbol: "AAPL",
    assetType: "equity",
    side: "BUY",
    orderType: "MARKET",
    timeInForce: "DAY",
    extendedHours: false,
    qty: new Decimal("10.00000000"),
    notional: null,
    filledQty: new Decimal("0"),
    filledAvgPrice: null,
    limitPrice: null,
    stopPrice: null,
    trailPercent: null,
    trailPrice: null,
    status: "PENDING_NEW",
    statusMessage: null,
    submittedAt: new Date("2024-01-01"),
    acceptedAt: null,
    filledAt: null,
    canceledAt: null,
    expiresAt: null,
    updatedAt: new Date("2024-01-01"),
    ...overrides,
  };
}

export function makePosition(overrides?: Partial<Position>): Position {
  return {
    id: "pos-1",
    accountId: "acct-1",
    symbol: "AAPL",
    exchange: null,
    assetType: "equity",
    quantity:     new Decimal("10.00000000"),
    averageCost:  new Decimal("150.0000"),
    totalCost:    new Decimal("1500.0000"),
    currentPrice: null,
    marketValue:  null,
    unrealizedPnl:    null,
    unrealizedPnlPct: null,
    realizedPnl:  new Decimal("0.0000"),
    updatedAt: new Date("2024-01-01"),
    ...overrides,
  };
}

export function makeQuote(symbol = "AAPL", price = 155.00) {
  return {
    symbol,
    shortName: symbol,
    longName:  symbol,
    price,
    previousClose: price - 1,
    change: 1,
    changePercent: 0.65,
    open: price - 2, high: price + 3, low: price - 3,
    volume: 50_000_000,
    currency: "USD",
    exchange: "NASDAQ",
    exchangeName: "NasdaqGS",
    marketState: "REGULAR" as const,
    updatedAt: new Date().toISOString(),
  };
}
```

**Decimal precision rules:**
- Always construct `Decimal` from a _string_, not a number:
  `new Decimal("150.0000")` ✅  vs  `new Decimal(150.0000)` ⚠️
- Compare Decimal results with `.equals()` or `.toFixed()`, not `===`:
  `expect(result.equals(new Decimal("150.0750"))).toBe(true)`

---

## 6. Service Class Test Template

```ts
// apps/web/lib/trading/__tests__/fill-engine.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

// ─── Mock dependencies first (hoisted) ───────────────

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    order:    { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    fill:     { create: vi.fn() },
    position: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(),
                delete: vi.fn(), findMany: vi.fn() },
    account:  { update: vi.fn() },
    transaction:    { create: vi.fn() },
    equitySnapshot: { create: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getQuote: vi.fn(), getQuotes: vi.fn() },
}));

// ─── Import after mocks ───────────────────────────────

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { SimulatedFillEngine } from "@/lib/trading/fill-engine";
import { makeAccount, makeOrder, makePosition, makeQuote } from "./fixtures";

const prismaMock = vi.mocked(prisma);
const mdsMock    = vi.mocked(marketDataService);

// ─── Tests ───────────────────────────────────────────

describe("SimulatedFillEngine", () => {
  let engine: SimulatedFillEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new SimulatedFillEngine();

    // Default: $transaction runs the callback with the same mock handles
    prismaMock.$transaction.mockImplementation(async (cb) =>
      cb({
        fill:           prismaMock.fill,
        order:          prismaMock.order,
        position:       prismaMock.position,
        account:        prismaMock.account,
        transaction:    prismaMock.transaction,
        equitySnapshot: prismaMock.equitySnapshot,
      })
    );

    // Default: no existing position
    prismaMock.position.findUnique.mockResolvedValue(null);
    // Default: no other positions for snapshot
    prismaMock.position.findMany.mockResolvedValue([]);
    // Default: account update returns the account
    prismaMock.account.update.mockResolvedValue(makeAccount());
  });

  describe("processNewOrder", () => {
    it("warns and returns early when order not found", async () => {
      prismaMock.order.findUnique.mockResolvedValue(null);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.processNewOrder("missing-id");

      expect(prismaMock.order.update).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("not found"));
    });

    it("transitions MARKET order to ACCEPTED then fills immediately", async () => {
      const account = makeAccount();
      const order   = makeOrder({ orderType: "MARKET", account } as never);
      prismaMock.order.findUnique.mockResolvedValue(order);
      prismaMock.order.update.mockResolvedValue(order);
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 150));

      await engine.processNewOrder(order.id);

      // First update: ACCEPTED
      expect(prismaMock.order.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "ACCEPTED" }) })
      );
      // Fill was created
      expect(prismaMock.fill.create).toHaveBeenCalledOnce();
    });

    it("transitions LIMIT order to ACCEPTED then OPEN (no fill)", async () => {
      const account = makeAccount();
      const order   = makeOrder({ orderType: "LIMIT", limitPrice: new Decimal("148"), account } as never);
      prismaMock.order.findUnique.mockResolvedValue(order);
      prismaMock.order.update.mockResolvedValue(order);

      await engine.processNewOrder(order.id);

      expect(prismaMock.order.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: "OPEN" } })
      );
      expect(prismaMock.fill.create).not.toHaveBeenCalled();
    });
  });
});
```

---

## 7. API Route Handler Test Template

```ts
// apps/web/app/api/v1/orders/__tests__/route.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks first ─────────────────────────────────────

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    order:   { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    quoteCache: { findUnique: vi.fn() },
    position: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: { processNewOrder: vi.fn().mockResolvedValue(undefined) },
}));

// ─── Imports after mocks ──────────────────────────────

import { GET, POST, DELETE } from "@/app/api/v1/orders/route";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { makeAccount, makeOrder } from "./fixtures";

const prismaMock = vi.mocked(prisma);
const authMock   = vi.mocked(authenticateRequest);

// ─── Helpers ─────────────────────────────────────────

/** Builds a real Request object for the given URL and options. */
function makeRequest(
  url: string,
  options: RequestInit = {},
): Request {
  return new Request(`http://localhost${url}`, options);
}

function jsonRequest(url: string, body: unknown, method = "POST"): Request {
  return makeRequest(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── Tests ───────────────────────────────────────────

describe("GET /api/v1/orders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({
      userId: "user-1",
      scopes: ["sandbox:read", "sandbox:write"],
      mode: "session",
    });
    prismaMock.account.findFirst.mockResolvedValue(makeAccount());
    prismaMock.order.findMany.mockResolvedValue([]);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(makeRequest("/api/v1/orders"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("returns empty list when no account exists", async () => {
    prismaMock.account.findFirst.mockResolvedValue(null);
    const res = await GET(makeRequest("/api/v1/orders"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orders: [] });
  });

  it("returns orders for the authenticated user's account", async () => {
    const order = makeOrder();
    prismaMock.order.findMany.mockResolvedValue([order]);
    const res = await GET(makeRequest("/api/v1/orders"));
    const body = await res.json();
    expect(body.orders).toHaveLength(1);
    expect(body.orders[0].id).toBe(order.id);
  });
});

describe("POST /api/v1/orders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({
      userId: "user-1",
      scopes: ["sandbox:read", "sandbox:write"],
      mode: "session",
    });
    prismaMock.account.findFirst.mockResolvedValue(makeAccount());
    prismaMock.quoteCache.findUnique.mockResolvedValue(null);
    prismaMock.order.create.mockResolvedValue(makeOrder());
  });

  it("returns 422 when validation fails (missing qty and notional)", async () => {
    const res = await POST(
      jsonRequest("/api/v1/orders", { symbol: "AAPL", side: "BUY", type: "MARKET" })
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
  });

  it("creates and returns order with 201 for valid MARKET BUY", async () => {
    const res = await POST(
      jsonRequest("/api/v1/orders", {
        symbol: "AAPL", side: "BUY", type: "MARKET", qty: 10
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.order.id).toBeDefined();
  });

  it("returns 422 for insufficient buying power", async () => {
    prismaMock.account.findFirst.mockResolvedValue(
      makeAccount({ cashBalance: new Decimal("100.00") })
    );
    prismaMock.quoteCache.findUnique.mockResolvedValue({
      symbol: "AAPL", lastPrice: new Decimal("200"), updatedAt: new Date(),
      shortName: null, bidPrice: null, askPrice: null,
      volume: null, changeAmt: null, changePct: null,
    });
    const res = await POST(
      jsonRequest("/api/v1/orders", {
        symbol: "AAPL", side: "BUY", type: "MARKET", qty: 10
      })
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("Insufficient buying power");
  });
});
```

---

## 8. Zod Validator Test Template

```ts
// apps/web/lib/validations/__tests__/order.test.ts
import { describe, it, expect } from "vitest";
import { PlaceOrderSchema } from "@/lib/validations/order";

describe("PlaceOrderSchema", () => {
  const base = { symbol: "AAPL", side: "BUY", type: "MARKET", qty: 10 };

  it("accepts a valid MARKET BUY order", () => {
    const result = PlaceOrderSchema.safeParse(base);
    expect(result.success).toBe(true);
  });

  it("uppercases symbol", () => {
    const result = PlaceOrderSchema.safeParse({ ...base, symbol: "aapl" });
    expect(result.success && result.data.symbol).toBe("AAPL");
  });

  it("rejects when both qty and notional are missing", () => {
    const { qty, ...rest } = base;
    const result = PlaceOrderSchema.safeParse(rest);
    expect(result.success).toBe(false);
    expect(result.error?.flatten().formErrors[0]).toMatch(/qty or notional/);
  });

  it("rejects LIMIT order without limit_price", () => {
    const result = PlaceOrderSchema.safeParse({ ...base, type: "LIMIT" });
    expect(result.success).toBe(false);
    expect(result.error?.flatten().formErrors[0]).toMatch(/limit_price/);
  });

  it("accepts LIMIT order with limit_price", () => {
    const result = PlaceOrderSchema.safeParse({ ...base, type: "LIMIT", limit_price: 150 });
    expect(result.success).toBe(true);
  });
});
```

---

## 9. Gotchas Specific to This Codebase

### `prisma.$transaction` must be synchronous in tests

If your mock uses `mockResolvedValue` instead of `mockImplementation`, the
callback never executes and all `tx.*` calls inside the transaction are silently
skipped. Always use `mockImplementation(async (cb) => cb(txMock))`.

### Route handlers use async `params`

Dynamic route handlers take `{ params: Promise<{ id: string }> }`. In tests,
provide a resolved promise:

```ts
const ctx = { params: Promise.resolve({ id: "ord-1" }) };
const res = await GET(req, ctx);
```

### `authenticateRequest` checks the `Authorization` header

When testing `lib/auth/request-auth.ts` itself (not routes), pass a `Request`
with the header:

```ts
const req = new Request("http://localhost/", {
  headers: { Authorization: "Bearer pt_abc123..." },
});
```

### Decimal equality

Prisma `Decimal` objects do not equal JavaScript numbers with `===`.

```ts
// ❌ Will fail even if values match
expect(result.cashBalance).toBe(99000);

// ✅ Correct
expect(new Decimal(result.cashBalance).equals(new Decimal("99000.0000"))).toBe(true);
// or
expect(result.cashBalance.toFixed(4)).toBe("99000.0000");
```

### Suppress expected console output

Tests for error paths trigger `console.warn` and `console.error`. Suppress
them so test output stays clean:

```ts
const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
// ... act ...
expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("some error"));
consoleSpy.mockRestore();
```

### `vi.mock` is hoisted

Vitest statically hoists `vi.mock(...)` calls to the top of the file.
Always import the module _after_ the `vi.mock(...)` declarations — even if
they appear before in source order, the mock will be in place by the time
the import runs.

---

## 10. Coverage Targets

| Category | Statement | Branch |
|---|---|---|
| Service classes (`lib/trading/`, `lib/market-data/`, `lib/auth/`) | ≥ 90% | ≥ 85% |
| API route handlers | ≥ 85% | ≥ 80% |
| Zod validators | 100% | 100% |

Check per-file coverage after a suite is done:

```bash
cd apps/web && pnpm test:coverage
```

Look for uncovered branches in the `lib/` column of the text report. Every
`if` that guards a status code (401, 404, 422, 500) needs at least one test.

---

## 11. Checklist Before Marking a Test Suite Done

- [ ] `vi.mock(...)` for every external dependency the module imports.
- [ ] `vi.clearAllMocks()` in `beforeEach` so tests are independent.
- [ ] `$transaction` mock executes the callback (not just returns a value).
- [ ] Every HTTP status code the route can return has at least one test.
- [ ] Every Zod refinement has at least one valid and one invalid test case.
- [ ] Time-sensitive code (`expireDayOrders`, `isMarketHours`) uses `vi.useFakeTimers()`.
- [ ] Decimal comparisons use `.equals()` or `.toFixed()`, not `===` or `toBe(number)`.
- [ ] `console.error/warn` calls in error paths are spied on, not silently swallowed.
- [ ] `pnpm test` passes with no skipped tests.
