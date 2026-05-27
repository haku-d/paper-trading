# Phase 6 — Live Trading via SnapTrade: Comprehensive Implementation Plan

> **Goal:** Real brokerage orders via Wealthsimple (and any SnapTrade-supported broker).  
> **Weeks:** 11–13 | **Deliverable:** User can connect Wealthsimple and place real orders from the app.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Prerequisites & Setup](#2-prerequisites--setup)
3. [Task Breakdown](#3-task-breakdown)
   - [3.1 Encryption Utility](#31-encryption-utility)
   - [3.2 SnapTradeService Wrapper](#32-snapttradeservice-wrapper)
   - [3.3 Database Migration](#33-database-migration)
   - [3.4 OAuth Connect Endpoint](#34-oauth-connect-endpoint)
   - [3.5 Webhook Handler](#35-webhook-handler)
   - [3.6 Connections API](#36-connections-api)
   - [3.7 Live Order Engine](#37-live-order-engine)
   - [3.8 Order Route Integration](#38-order-route-integration)
   - [3.9 Live Order Cancel & Replace](#39-live-order-cancel--replace)
   - [3.10 Background Sync Job](#310-background-sync-job)
   - [3.11 resolveAccount LIVE Support](#311-resolveaccount-live-support)
   - [3.12 Brokerage Settings UI](#312-brokerage-settings-ui)
   - [3.13 Live Mode Visual Distinction](#313-live-mode-visual-distinction)
4. [Data Flow Diagrams](#4-data-flow-diagrams)
5. [File Tree Delta](#5-file-tree-delta)
6. [Environment Variables](#6-environment-variables)
7. [Dependency Install](#7-dependency-install)
8. [Testing Checklist](#8-testing-checklist)
9. [Implementation Order & Dependency Graph](#9-implementation-order--dependency-graph)

---

## 1. Architecture Overview

Phase 6 threads a second path through the existing order pipeline. The key insight is that the `resolveAccount` function already returns an `Account` record — adding `mode === "LIVE"` branching to the order routes is the central integration point.

```
POST /api/v1/orders
        │
        ▼
  resolveAccount()      ← already reads active-account-id cookie
        │
   account.mode?
   ┌────┴────┐
SANDBOX    LIVE
   │          │
fillEngine  liveOrderEngine
(existing)  (new — wraps SnapTradeService)
   │          │
PostgreSQL  SnapTrade API → Brokerage
   │          │
   └────┬─────┘
        ▼
   Local DB (mirrored for unified history)
```

SnapTrade webhooks fire asynchronously to keep the local mirror up-to-date without polling on every request.

---

## 2. Prerequisites & Setup

### 2.1 Register for SnapTrade Developer Account

1. Go to [app.snaptrade.com/developers](https://app.snaptrade.com/developers) and create an account.
2. Create an application — note down:
   - `clientId` → becomes `SNAPTRADE_CLIENT_ID`
   - `consumerKey` → becomes `SNAPTRADE_CONSUMER_KEY` (used for HMAC signatures)
3. In the SnapTrade dashboard, register your webhook URL:
   - Development: use [ngrok](https://ngrok.com/) to expose `localhost:3000/api/webhooks/snaptrade`
   - Production: `https://yourdomain.com/api/webhooks/snaptrade`
4. Note the webhook signing secret (it is the same `consumerKey` for request verification).

### 2.2 Generate Encryption Key

```sh
openssl rand -hex 32
```

This 64-character hex string is your `ENCRYPTION_KEY` for AES-256-GCM encryption of `snapTradeUserSecret`.

---

## 3. Task Breakdown

### 3.1 Encryption Utility

**File:** `apps/web/lib/crypto.ts`

The `snapTradeUserSecret` is a long-lived credential that must never be stored in plaintext. Use Node.js `crypto` module (no additional dependency) with AES-256-GCM authenticated encryption.

```typescript
// apps/web/lib/crypto.ts
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

const ALGORITHM = "aes-256-gcm";
const KEY = Buffer.from(process.env.ENCRYPTION_KEY!, "hex"); // 32 bytes = 64 hex chars

/** Encrypts plaintext → "iv:authTag:ciphertext" (all hex-encoded, colon-delimited) */
export function encrypt(plaintext: string): string {
  const iv = randomBytes(12); // 96-bit IV for GCM
  const cipher = createCipheriv(ALGORITHM, KEY, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return [iv.toString("hex"), authTag.toString("hex"), encrypted.toString("hex")].join(":");
}

/** Decrypts "iv:authTag:ciphertext" → plaintext */
export function decrypt(encoded: string): string {
  const [ivHex, authTagHex, encryptedHex] = encoded.split(":");
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const encrypted = Buffer.from(encryptedHex, "hex");
  const decipher = createDecipheriv(ALGORITHM, KEY, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}
```

**Key points:**
- `ENCRYPTION_KEY` must be exactly 32 bytes (64 hex chars). Validate at startup.
- The IV is random for every encryption call — same plaintext encrypts to different ciphertext each time.
- The `authTag` prevents tampering; decryption throws if the ciphertext is modified.
- Add a startup validation guard in `instrumentation.ts`:
  ```typescript
  if (process.env.ENCRYPTION_KEY?.length !== 64) {
    throw new Error("ENCRYPTION_KEY must be a 64-character hex string (32 bytes)");
  }
  ```

---

### 3.2 SnapTradeService Wrapper

**File:** `apps/web/lib/services/snaptrade.ts`

Install the official SDK (see §7) and wrap it with application-specific concerns: encryption/decryption, DB lookups, and error normalization.

```typescript
// apps/web/lib/services/snaptrade.ts
import { Snaptrade } from "snaptrade-typescript-sdk";
import { prisma } from "@/lib/db";
import { encrypt, decrypt } from "@/lib/crypto";

// Singleton SDK instance — credentials are per-request via userId/userSecret
function getSdk() {
  return new Snaptrade({
    clientId: process.env.SNAPTRADE_CLIENT_ID!,
    consumerKey: process.env.SNAPTRADE_CONSUMER_KEY!,
  });
}

export class SnapTradeService {
  // ── User registration ──────────────────────────────────

  /**
   * Register a new SnapTrade user (idempotent — called on first connect attempt).
   * Stores encrypted userSecret in DB.
   */
  async ensureUser(userId: string): Promise<{ snapUserId: string; userSecret: string }> {
    // Check if already registered
    const existing = await prisma.snapTradeConnection.findFirst({
      where: { userId },
    });
    if (existing) {
      return {
        snapUserId: existing.snapTradeUserId,
        userSecret: decrypt(existing.snapTradeUserSecret),
      };
    }

    const sdk = getSdk();
    const res = await sdk.authentication.registerSnapTradeUser({
      userId,
    });

    const snapUserId: string = res.data.userId!;
    const userSecret: string = res.data.userSecret!;

    // We store the secret encrypted. The Connection record is created
    // after the webhook fires (CONNECTION_ADDED). We need a staging record
    // to survive the redirect round-trip — use a "pending" connection.
    await prisma.snapTradeConnection.create({
      data: {
        userId,
        snapTradeUserId: snapUserId,
        snapTradeUserSecret: encrypt(userSecret),
        authorizationId: `pending-${userId}`, // overwritten by webhook
        brokerage: "",
        brokerageName: "",
        status: "pending",
      },
    });

    return { snapUserId, userSecret };
  }

  /**
   * Generate an OAuth portal URL for the user to connect their brokerage.
   * broker is optional (e.g. "WEALTHSIMPLE"); omit to show broker picker.
   */
  async getLoginPortalUrl(
    userId: string,
    options?: { broker?: string; reconnect?: string }
  ): Promise<string> {
    const sdk = getSdk();
    const { snapUserId, userSecret } = await this.ensureUser(userId);

    const res = await sdk.authentication.loginSnapTradeUser({
      userId: snapUserId,
      userSecret,
      broker: options?.broker,
      reconnect: options?.reconnect,
      connectionType: "trade",
    });

    return res.data.redirectURI!;
  }

  // ── Connections ────────────────────────────────────────

  async listConnections(userId: string) {
    const sdk = getSdk();
    const { snapUserId, userSecret } = await this.ensureUser(userId);

    const res = await sdk.connections.listBrokerageAuthorizations({
      userId: snapUserId,
      userSecret,
    });
    return res.data;
  }

  async deleteConnection(userId: string, authorizationId: string) {
    const sdk = getSdk();
    const { snapUserId, userSecret } = await this.ensureUser(userId);

    await sdk.connections.removeBrokerageAuthorization({
      userId: snapUserId,
      userSecret,
      authorizationId,
    });

    await prisma.snapTradeConnection.deleteMany({
      where: { userId, authorizationId },
    });
  }

  // ── Account sync ───────────────────────────────────────

  /**
   * Sync balances, positions, and recent orders for a LIVE account.
   */
  async syncAccount(userId: string, accountId: string): Promise<void> {
    const connection = await prisma.snapTradeConnection.findFirst({
      where: { userId },
      include: { accounts: { where: { id: accountId } } },
    });
    if (!connection || connection.accounts.length === 0) return;

    const account = connection.accounts[0];
    if (!account.externalAcctId) return;

    const sdk = getSdk();
    const snapUserId = connection.snapTradeUserId;
    const userSecret = decrypt(connection.snapTradeUserSecret);
    const externalAcctId = account.externalAcctId;

    // 1. Balances
    const balancesRes = await sdk.accountInformation.getUserAccountBalance({
      userId: snapUserId,
      userSecret,
      accountId: externalAcctId,
    });
    const cashCurrency = balancesRes.data.find((b: { currency?: string }) => b.currency === "USD" || b.currency === "CAD");
    if (cashCurrency?.cash != null) {
      await prisma.account.update({
        where: { id: account.id },
        data: { cashBalance: cashCurrency.cash },
      });
    }

    // 2. Positions
    const positionsRes = await sdk.accountInformation.getUserAccountPositions({
      userId: snapUserId,
      userSecret,
      accountId: externalAcctId,
    });
    for (const pos of positionsRes.data ?? []) {
      if (!pos.symbol?.symbol) continue;
      const symbol = pos.symbol.symbol.toUpperCase();
      await prisma.position.upsert({
        where: { accountId_symbol: { accountId: account.id, symbol } },
        update: {
          quantity: pos.units ?? 0,
          averageCost: pos.average_purchase_price ?? 0,
          totalCost: (pos.average_purchase_price ?? 0) * (pos.units ?? 0),
          currentPrice: pos.price ?? null,
          marketValue: pos.market_value ?? null,
          unrealizedPnl: pos.open_pnl ?? null,
        },
        create: {
          accountId: account.id,
          symbol,
          quantity: pos.units ?? 0,
          averageCost: pos.average_purchase_price ?? 0,
          totalCost: (pos.average_purchase_price ?? 0) * (pos.units ?? 0),
          currentPrice: pos.price ?? null,
          marketValue: pos.market_value ?? null,
          unrealizedPnl: pos.open_pnl ?? null,
        },
      });
    }

    // 3. Update lastSyncedAt
    await prisma.snapTradeConnection.update({
      where: { id: connection.id },
      data: { lastSyncedAt: new Date() },
    });

    // 4. Equity snapshot
    const positions = await prisma.position.findMany({ where: { accountId: account.id } });
    const marketValue = positions.reduce(
      (s, p) => s + Number(p.marketValue ?? p.averageCost) * Number(p.quantity), 0
    );
    const cash = Number(account.cashBalance);
    await prisma.equitySnapshot.create({
      data: {
        accountId: account.id,
        equity: cash + marketValue,
        cash,
        marketValue,
        snapshotAt: new Date(),
      },
    });
  }

  // ── Order placement ────────────────────────────────────

  /**
   * Place a live order via SnapTrade.
   * Uses the two-step impact → commit flow.
   */
  async placeOrder(
    userId: string,
    account: { id: string; externalAcctId: string },
    input: LiveOrderInput,
  ): Promise<{ brokerage_order_id: string; status: string }> {
    const connection = await prisma.snapTradeConnection.findFirst({
      where: { userId },
    });
    if (!connection) throw new Error("No SnapTrade connection found");

    const sdk = getSdk();
    const snapUserId = connection.snapTradeUserId;
    const userSecret = decrypt(connection.snapTradeUserSecret);

    // 1. Impact check — validates the order and returns a short-lived trade_id
    const impactRes = await sdk.trading.getOrderImpact({
      userId: snapUserId,
      userSecret,
      account_id: account.externalAcctId,
      action: input.side,           // "BUY" | "SELL"
      order_type: input.orderType,  // "Market" | "Limit" | "Stop" | "StopLimit"
      time_in_force: input.timeInForce, // "Day" | "GTC"
      units: input.qty ?? undefined,
      price: input.limitPrice ?? undefined,
      stop: input.stopPrice ?? undefined,
      universal_symbol_id: await this._resolveUniversalSymbolId(snapUserId, userSecret, input.symbol),
    });

    const tradeId = impactRes.data?.trade?.id;
    if (!tradeId) throw new Error("SnapTrade did not return a trade_id for impact check");

    // 2. Commit the order
    const commitRes = await sdk.trading.placeOrder({
      userId: snapUserId,
      userSecret,
      tradeId,
    });

    const brokerageOrder = commitRes.data?.order;
    if (!brokerageOrder) throw new Error("SnapTrade order commit returned no order object");

    return {
      brokerage_order_id: brokerageOrder.brokerage_order_id ?? "",
      status: brokerageOrder.status ?? "submitted",
    };
  }

  /** Cancel a live order by its brokerage order ID. */
  async cancelOrder(userId: string, externalAcctId: string, brokerageOrderId: string) {
    const connection = await prisma.snapTradeConnection.findFirst({ where: { userId } });
    if (!connection) throw new Error("No SnapTrade connection found");

    const sdk = getSdk();
    const snapUserId = connection.snapTradeUserId;
    const userSecret = decrypt(connection.snapTradeUserSecret);

    await sdk.trading.cancelUserAccountOrder({
      userId: snapUserId,
      userSecret,
      accountId: externalAcctId,
      brokerage_order_id: brokerageOrderId,
    });
  }

  // ── Symbol resolution ──────────────────────────────────

  private _symbolCache = new Map<string, string>(); // symbol → universalSymbolId

  private async _resolveUniversalSymbolId(
    snapUserId: string,
    userSecret: string,
    symbol: string,
  ): Promise<string> {
    if (this._symbolCache.has(symbol)) return this._symbolCache.get(symbol)!;

    const sdk = getSdk();
    const res = await sdk.referenceData.symbolSearchUserAccount({
      userId: snapUserId,
      userSecret,
      substring: symbol,
    });
    const match = res.data?.find((s: { symbol?: string; id?: string }) => s.symbol === symbol);
    if (!match?.id) throw new Error(`Symbol ${symbol} not found in SnapTrade`);

    this._symbolCache.set(symbol, match.id);
    return match.id;
  }
}

export type LiveOrderInput = {
  symbol: string;
  side: "BUY" | "SELL";
  orderType: "Market" | "Limit" | "Stop" | "StopLimit";
  timeInForce: "Day" | "GTC";
  qty?: number;
  limitPrice?: number;
  stopPrice?: number;
};

export const snapTradeService = new SnapTradeService();
```

**Notes:**
- The SnapTrade SDK uses `userId` as the *SnapTrade-internal* user ID (same as our `userId` for simplicity, but stored as `snapTradeUserId`).
- The `_symbolCache` is process-lifetime only; this is fine since universal symbol IDs are stable. In production, consider caching in `QuoteCache` or Redis.
- `ensureUser` is idempotent — it handles the race condition where a user starts two connect flows simultaneously by using a `pending-` prefixed `authorizationId`.

---

### 3.3 Database Migration

The existing `SnapTradeConnection` schema is correct. Two adjustments are needed:

#### 3.3.1 Mark `snapTradeUserSecret` as encrypted

No schema change needed — the column stores the encrypted string as `String`. The service layer handles encryption/decryption transparently.

However, add a **comment annotation** to make this explicit, and add the `snapTradePendingUserId` staging field:

```prisma
// In prisma/schema.prisma — update SnapTradeConnection:
model SnapTradeConnection {
  id                  String    @id @default(cuid())
  userId              String
  snapTradeUserId     String
  /// Stored AES-256-GCM encrypted as "iv:authTag:ciphertext"
  snapTradeUserSecret String
  authorizationId     String    @unique
  brokerage           String
  brokerageName       String
  status              String    @default("active")  // "pending" | "active" | "error"
  connectionType      String    @default("trade")
  lastSyncedAt        DateTime?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt

  accounts Account[]

  @@index([userId])
}
```

Run the migration:
```sh
cd apps/web
pnpm prisma migrate dev --name add_snaptrade_connection_index
```

#### 3.3.2 `ApiKey` scopes for live mode

No migration needed. The existing `scopes` string array on `ApiKey` already supports `live:read` and `live:write`. Update `request-auth.ts` defaults for new keys created when a live account exists.

---

### 3.4 OAuth Connect Endpoint

**File:** `apps/web/app/api/v1/snaptrade/connect/route.ts`

```typescript
// POST /api/v1/snaptrade/connect
// Body: { broker?: string, reconnect?: string }
// Returns: { redirectURI: string }

import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";
import { z } from "zod";

const ConnectSchema = z.object({
  broker: z.string().optional(),
  reconnect: z.string().optional(), // authorizationId to reconnect
});

export async function POST(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const parsed = ConnectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const redirectURI = await snapTradeService.getLoginPortalUrl(
      auth.userId,
      parsed.data,
    );
    return NextResponse.json({ redirectURI });
  } catch (err) {
    console.error("[POST /api/v1/snaptrade/connect]", err);
    return NextResponse.json(
      { error: "Failed to generate SnapTrade login URL" },
      { status: 500 },
    );
  }
}
```

---

### 3.5 Webhook Handler

**File:** `apps/web/app/api/webhooks/snaptrade/route.ts`

SnapTrade posts events to this endpoint after OAuth completion and order fills.

```typescript
// POST /api/webhooks/snaptrade
// SnapTrade signs requests with HMAC-SHA256: header "Signature" = HMAC(consumerKey, rawBody)

import { NextResponse } from "next/server";
import { createHmac } from "crypto";
import { prisma } from "@/lib/db";
import { snapTradeService } from "@/lib/services/snaptrade";
import { encrypt } from "@/lib/crypto";

// Verify HMAC signature from SnapTrade
function verifySignature(rawBody: string, signature: string): boolean {
  const expected = createHmac("sha256", process.env.SNAPTRADE_CONSUMER_KEY!)
    .update(rawBody)
    .digest("base64");
  return expected === signature;
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("Signature") ?? "";

  if (!verifySignature(rawBody, signature)) {
    console.warn("[SnapTrade Webhook] Invalid signature — request rejected");
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: { type: string; [key: string]: unknown };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  console.log(`[SnapTrade Webhook] Event: ${event.type}`);

  try {
    switch (event.type) {
      case "CONNECTION_ADDED":
        await handleConnectionAdded(event);
        break;
      case "CONNECTION_REMOVED":
        await handleConnectionRemoved(event);
        break;
      case "ACCOUNT_HOLDINGS_UPDATED":
        await handleHoldingsUpdated(event);
        break;
      case "ORDER_EXECUTED":
        await handleOrderExecuted(event);
        break;
      default:
        // Unknown events are silently acknowledged
        break;
    }
  } catch (err) {
    console.error("[SnapTrade Webhook] Handler error:", err);
    // Return 200 anyway — SnapTrade retries on non-2xx
    return NextResponse.json({ ok: true, warning: "Handler error" });
  }

  return NextResponse.json({ ok: true });
}

// ── Event handlers ─────────────────────────────────────

async function handleConnectionAdded(event: Record<string, unknown>) {
  // event.userId      → SnapTrade userId (= our userId)
  // event.authorization → { id, brokerage, brokerageName, ... }
  const snapUserId = event.userId as string;
  const auth = event.authorization as Record<string, unknown>;

  if (!snapUserId || !auth?.id) return;

  // Find the pending connection record created during ensureUser
  const pending = await prisma.snapTradeConnection.findFirst({
    where: { snapTradeUserId: snapUserId },
  });
  if (!pending) {
    console.warn(`[Webhook:CONNECTION_ADDED] No pending record for snapUserId=${snapUserId}`);
    return;
  }

  // Update to active with real authorizationId
  await prisma.snapTradeConnection.update({
    where: { id: pending.id },
    data: {
      authorizationId: auth.id as string,
      brokerage: (auth.brokerage_slug as string) ?? "",
      brokerageName: (auth.brokerage_name as string) ?? "",
      status: "active",
    },
  });

  // Fetch and create the linked brokerage accounts
  const accounts = (event.accounts as Array<{
    id: string;
    name: string;
    currency?: string;
    number?: string;
  }>) ?? [];

  for (const extAcct of accounts) {
    await prisma.account.upsert({
      where: {
        // Use a synthetic unique key combining userId + externalAcctId
        // This requires adding a @@unique([userId, externalAcctId]) to the schema.
        // For now, check by externalAcctId.
        // See migration note in §3.3.
        id: "placeholder", // handled by create below
      },
      update: {},
      create: {
        userId: pending.userId,
        mode: "LIVE",
        name: extAcct.name ?? "Live Account",
        currency: extAcct.currency ?? "USD",
        cashBalance: 0,
        initialBalance: 0,
        snapTradeCxnId: pending.id,
        externalAcctId: extAcct.id,
        active: true,
      },
    }).catch(async () => {
      // upsert by externalAcctId if already exists
      const existing = await prisma.account.findFirst({
        where: { externalAcctId: extAcct.id },
      });
      if (!existing) {
        await prisma.account.create({
          data: {
            userId: pending.userId,
            mode: "LIVE",
            name: extAcct.name ?? "Live Account",
            currency: extAcct.currency ?? "USD",
            cashBalance: 0,
            initialBalance: 0,
            snapTradeCxnId: pending.id,
            externalAcctId: extAcct.id,
            active: true,
          },
        });
      }
    });
  }

  // Initial sync for all newly created live accounts
  const liveAccounts = await prisma.account.findMany({
    where: { userId: pending.userId, mode: "LIVE" },
  });
  for (const acct of liveAccounts) {
    snapTradeService.syncAccount(pending.userId, acct.id).catch(console.error);
  }
}

async function handleConnectionRemoved(event: Record<string, unknown>) {
  const authorizationId = event.authorizationId as string;
  if (!authorizationId) return;

  await prisma.snapTradeConnection.updateMany({
    where: { authorizationId },
    data: { status: "removed" },
  });
  // Deactivate linked accounts
  const conn = await prisma.snapTradeConnection.findUnique({
    where: { authorizationId },
    include: { accounts: true },
  });
  if (conn) {
    await prisma.account.updateMany({
      where: { snapTradeCxnId: conn.id },
      data: { active: false },
    });
  }
}

async function handleHoldingsUpdated(event: Record<string, unknown>) {
  // Trigger a sync for the relevant account
  const userId = event.userId as string;
  const externalAcctId = event.accountId as string;
  if (!userId || !externalAcctId) return;

  const account = await prisma.account.findFirst({
    where: { externalAcctId, mode: "LIVE" },
  });
  if (account) {
    snapTradeService.syncAccount(userId, account.id).catch(console.error);
  }
}

async function handleOrderExecuted(event: Record<string, unknown>) {
  // Map brokerage order status back to our DB order record
  const brokerageOrderId = event.brokerage_order_id as string;
  const status = event.status as string;
  if (!brokerageOrderId) return;

  const order = await prisma.order.findFirst({
    where: { externalOrderId: brokerageOrderId },
  });
  if (!order) return;

  const mappedStatus = mapSnapTradeOrderStatus(status);
  await prisma.order.update({
    where: { id: order.id },
    data: {
      status: mappedStatus,
      filledQty: (event.filled_quantity as number) ?? order.filledQty,
      filledAvgPrice: (event.execution_price as number) ?? order.filledAvgPrice,
      filledAt: mappedStatus === "FILLED" ? new Date() : order.filledAt,
    },
  });
}

function mapSnapTradeOrderStatus(snapStatus: string): "OPEN" | "FILLED" | "CANCELED" | "REJECTED" | "PARTIALLY_FILLED" {
  switch (snapStatus?.toUpperCase()) {
    case "EXECUTED":
    case "FILLED": return "FILLED";
    case "PARTIAL": return "PARTIALLY_FILLED";
    case "CANCELED":
    case "CANCELLED": return "CANCELED";
    case "REJECTED":
    case "FAILED": return "REJECTED";
    default: return "OPEN";
  }
}
```

**Important:** Add `snaptrade` to `next.config.ts` as a trusted domain if using any image URLs from SnapTrade branding. No additional config is needed since this route handles raw POST bodies.

---

### 3.6 Connections API

**Files:**
- `apps/web/app/api/v1/snaptrade/connections/route.ts` — GET list
- `apps/web/app/api/v1/snaptrade/connections/[id]/route.ts` — DELETE disconnect
- `apps/web/app/api/v1/snaptrade/connections/[id]/sync/route.ts` — POST force sync

#### `connections/route.ts`
```typescript
// GET /api/v1/snaptrade/connections → list active connections with linked accounts
export async function GET(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const connections = await prisma.snapTradeConnection.findMany({
    where: { userId: auth.userId, status: { not: "removed" } },
    include: {
      accounts: {
        where: { active: true },
        select: { id: true, name: true, cashBalance: true, mode: true, currency: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  // Never expose the encrypted secret
  return NextResponse.json({
    connections: connections.map((c) => ({
      id: c.id,
      brokerage: c.brokerage,
      brokerageName: c.brokerageName,
      status: c.status,
      lastSyncedAt: c.lastSyncedAt,
      accounts: c.accounts,
    })),
  });
}
```

#### `connections/[id]/route.ts`
```typescript
// DELETE /api/v1/snaptrade/connections/:id → disconnect brokerage
export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const connection = await prisma.snapTradeConnection.findFirst({
    where: { id: params.id, userId: auth.userId },
  });
  if (!connection) return NextResponse.json({ error: "Connection not found" }, { status: 404 });

  await snapTradeService.deleteConnection(auth.userId, connection.authorizationId);
  return NextResponse.json({ ok: true });
}
```

#### `connections/[id]/sync/route.ts`
```typescript
// POST /api/v1/snaptrade/connections/:id/sync → force sync all accounts for a connection
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const connection = await prisma.snapTradeConnection.findFirst({
    where: { id: params.id, userId: auth.userId },
    include: { accounts: { where: { active: true } } },
  });
  if (!connection) return NextResponse.json({ error: "Connection not found" }, { status: 404 });

  const results = await Promise.allSettled(
    connection.accounts.map((acct) => snapTradeService.syncAccount(auth.userId, acct.id))
  );

  const errors = results
    .filter((r) => r.status === "rejected")
    .map((r) => (r as PromiseRejectedResult).reason?.message);

  return NextResponse.json({ ok: true, syncedAccounts: connection.accounts.length, errors });
}
```

---

### 3.7 Live Order Engine

**File:** `apps/web/lib/trading/live-order-engine.ts`

This module mirrors the interface of `SimulatedFillEngine` but calls SnapTrade and writes to the local DB for unified history.

```typescript
// apps/web/lib/trading/live-order-engine.ts
import type { Account, Order } from "@prisma/client";
import { prisma } from "@/lib/db";
import { snapTradeService, type LiveOrderInput } from "@/lib/services/snaptrade";

type OrderType = "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT";
type TimeInForce = "DAY" | "GTC" | "IOC" | "FOK";

function mapOrderType(t: OrderType): "Market" | "Limit" | "Stop" | "StopLimit" {
  switch (t) {
    case "MARKET": return "Market";
    case "LIMIT": return "Limit";
    case "STOP": return "Stop";
    case "STOP_LIMIT": return "StopLimit";
    default: return "Market";
  }
}

function mapTIF(tif: TimeInForce): "Day" | "GTC" {
  return tif === "GTC" ? "GTC" : "Day";
}

export class LiveOrderEngine {
  async processNewOrder(orderId: string): Promise<void> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { account: true },
    });
    if (!order) return;
    if (order.account.mode !== "LIVE") {
      throw new Error(`LiveOrderEngine called for non-LIVE account ${order.accountId}`);
    }
    if (!order.account.externalAcctId) {
      await this._markRejected(orderId, "Live account not linked to SnapTrade");
      return;
    }

    await prisma.order.update({
      where: { id: orderId },
      data: { status: "ACCEPTED", acceptedAt: new Date() },
    });

    try {
      const input: LiveOrderInput = {
        symbol: order.symbol,
        side: order.side === "BUY" || order.side === "BUY_TO_COVER" ? "BUY" : "SELL",
        orderType: mapOrderType(order.orderType as OrderType),
        timeInForce: mapTIF(order.timeInForce as TimeInForce),
        qty: order.qty ? Number(order.qty) : undefined,
        limitPrice: order.limitPrice ? Number(order.limitPrice) : undefined,
        stopPrice: order.stopPrice ? Number(order.stopPrice) : undefined,
      };

      const result = await snapTradeService.placeOrder(
        order.account.userId,
        { id: order.account.id, externalAcctId: order.account.externalAcctId },
        input,
      );

      await prisma.order.update({
        where: { id: orderId },
        data: {
          externalOrderId: result.brokerage_order_id || null,
          status: "OPEN", // brokerage-confirmed; webhook will update to FILLED
        },
      });
    } catch (err) {
      console.error("[LiveOrderEngine] placeOrder error:", err);
      await this._markRejected(orderId, (err as Error).message ?? "SnapTrade error");
    }
  }

  async cancelOrder(orderId: string): Promise<void> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { account: true },
    });
    if (!order?.externalOrderId || !order.account.externalAcctId) {
      throw new Error("Cannot cancel: missing externalOrderId or externalAcctId");
    }

    await snapTradeService.cancelOrder(
      order.account.userId,
      order.account.externalAcctId,
      order.externalOrderId,
    );

    await prisma.order.update({
      where: { id: orderId },
      data: { status: "CANCELED", canceledAt: new Date() },
    });
  }

  private async _markRejected(orderId: string, reason: string) {
    await prisma.order.update({
      where: { id: orderId },
      data: { status: "REJECTED", statusMessage: reason },
    });
  }
}

export const liveOrderEngine = new LiveOrderEngine();
```

---

### 3.8 Order Route Integration

**File:** `apps/web/app/api/v1/orders/route.ts` — modify POST

The key change is routing through `liveOrderEngine` when the resolved account is `LIVE`. The `resolveAccount` function already reads the cookie correctly; we just need to allow LIVE accounts to be returned.

```typescript
// In POST /api/v1/orders — replace the fillEngine call with mode-aware dispatch:

import { fillEngine } from "@/lib/trading/fill-engine";
import { liveOrderEngine } from "@/lib/trading/live-order-engine";

// ...after creating the Order record:

const engine = account.mode === "LIVE" ? liveOrderEngine : fillEngine;
engine.processNewOrder(order.id).catch((err) => {
  console.error(`[POST /api/v1/orders] processNewOrder error for ${order.id}:`, err);
});
```

**Also update the buying-power and sell-side checks** to skip them for LIVE accounts (SnapTrade's impact check handles this):

```typescript
// Wrap existing cash/position checks:
if (account.mode === "SANDBOX") {
  // ... existing buying-power check ...
  // ... existing sell-side position check ...
}
```

---

### 3.9 Live Order Cancel & Replace

**File:** `apps/web/app/api/v1/orders/[id]/route.ts`

Update the `DELETE` handler to call `liveOrderEngine.cancelOrder` for LIVE accounts:

```typescript
// DELETE /api/v1/orders/:id
export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  // ... auth + ownership check ...

  const order = await prisma.order.findFirst({
    where: { id: params.id, accountId: account.id },
    include: { account: true },
  });
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

  const cancelable = ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"];
  if (!cancelable.includes(order.status)) {
    return NextResponse.json({ error: "Order cannot be canceled" }, { status: 422 });
  }

  if (order.account.mode === "LIVE") {
    // Route to live engine (calls SnapTrade + updates DB)
    await liveOrderEngine.cancelOrder(order.id);
  } else {
    // Sandbox: direct DB update
    await prisma.order.update({
      where: { id: order.id },
      data: { status: "CANCELED", canceledAt: new Date() },
    });
  }

  return NextResponse.json({ ok: true });
}
```

**Note on Replace:** SnapTrade does not support order modification (replace) for most brokerages — it is a cancel + re-submit pattern. Implement `PATCH /orders/:id` for LIVE accounts as:
1. Validate the new parameters.
2. Call `liveOrderEngine.cancelOrder(existingOrderId)`.
3. Create a new order with the updated params and call `liveOrderEngine.processNewOrder(newOrderId)`.
4. Return the new order with `replacedById` reference (requires adding an optional `replacedById String?` field to the `Order` model).

---

### 3.10 Background Sync Job

**File:** `apps/web/lib/trading/live-account-syncer.ts`

Runs every 5 minutes and syncs all active LIVE accounts.

```typescript
// apps/web/lib/trading/live-account-syncer.ts
import { prisma } from "@/lib/db";
import { snapTradeService } from "@/lib/services/snaptrade";

let _interval: ReturnType<typeof setInterval> | null = null;
const INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

async function syncAllLiveAccounts(): Promise<void> {
  const liveAccounts = await prisma.account.findMany({
    where: { mode: "LIVE", active: true },
    include: { snapTradeCxn: true },
  });

  if (liveAccounts.length === 0) return;

  console.log(`[LiveAccountSyncer] Syncing ${liveAccounts.length} live accounts`);

  await Promise.allSettled(
    liveAccounts.map((acct) => {
      if (!acct.snapTradeCxn) return Promise.resolve();
      return snapTradeService.syncAccount(acct.userId, acct.id);
    })
  );
}

export function startLiveAccountSyncer(): void {
  if (_interval) return;
  console.log("[LiveAccountSyncer] Starting — syncing every 5 min");
  // Run once immediately on startup
  syncAllLiveAccounts().catch(console.error);
  _interval = setInterval(async () => {
    try { await syncAllLiveAccounts(); }
    catch (err) { console.error("[LiveAccountSyncer] Error:", err); }
  }, INTERVAL_MS);
  if (_interval.unref) _interval.unref();
}

export function stopLiveAccountSyncer(): void {
  if (_interval) { clearInterval(_interval); _interval = null; }
}
```

**Update `instrumentation.ts`** to start and stop the syncer:

```typescript
// instrumentation.ts — add alongside existing monitor/snapshotter:
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // ... existing calls ...
    importAndStartLiveSyncer();
  }
}

export async function cleanup() {
  // ... existing calls ...
  await importAndStopLiveSyncer();
}

async function importAndStartLiveSyncer() {
  const { startLiveAccountSyncer } = await import("./lib/trading/live-account-syncer");
  startLiveAccountSyncer();
}
async function importAndStopLiveSyncer() {
  const { stopLiveAccountSyncer } = await import("./lib/trading/live-account-syncer");
  stopLiveAccountSyncer();
}
```

---

### 3.11 `resolveAccount` LIVE Support

**File:** `apps/web/lib/auth/resolve-account.ts`

The current fallback only returns SANDBOX accounts. This must be generalized:

```typescript
// Replace the SANDBOX fallback with mode-aware resolution:
export async function resolveAccount(requestAuth: RequestAuth, request?: Request) {
  // 1. API key pinned to a specific account (unchanged)
  if (requestAuth.accountId) {
    return prisma.account.findFirst({
      where: { id: requestAuth.accountId, userId: requestAuth.userId, active: true },
    });
  }

  // 2. Session auth: honour the active-account-id cookie (unchanged logic, drop SANDBOX filter)
  if (requestAuth.mode === "session" && request) {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const match = cookieHeader.match(/(?:^|;\s*)active-account-id=([^;]+)/);
    const cookieAccountId = match?.[1];
    if (cookieAccountId) {
      const account = await prisma.account.findFirst({
        where: { id: cookieAccountId, userId: requestAuth.userId, active: true },
      });
      if (account) return account;
    }
  }

  // 3. Fallback: first active SANDBOX account (backward-compat for API keys without mode)
  return prisma.account.findFirst({
    where: { userId: requestAuth.userId, mode: "SANDBOX", active: true },
  });
}
```

This is a minimal change: drop the `mode: "SANDBOX"` filter from the cookie-based lookup so a user with an active LIVE account selected in the UI gets that account routed correctly.

---

### 3.12 Brokerage Settings UI

**File:** `apps/web/app/(dashboard)/settings/brokerage/page.tsx`

#### Page Structure

```
/settings/brokerage
├── Header: "Brokerage Connections"
├── If no connections: EmptyState with ConnectBrokerageButton
├── If connections exist:
│   ├── ConnectionCard per connection
│   │   ├── Brokerage logo/name
│   │   ├── Status badge (Active / Pending / Error)
│   │   ├── Linked account(s): name, currency, cash balance
│   │   ├── Last synced timestamp
│   │   ├── [Sync Now] button → POST /api/v1/snaptrade/connections/:id/sync
│   │   └── [Disconnect] button → DELETE /api/v1/snaptrade/connections/:id
└── [Add Another Broker] button
```

#### Key Components

**`components/settings/ConnectionCard.tsx`**
```typescript
// Props: connection: { id, brokerageName, status, lastSyncedAt, accounts[] }
// Uses: shadcn Card, Badge, Button, AlertDialog (for disconnect confirmation)
```

**`components/settings/ConnectBrokerageButton.tsx`**
```typescript
// 1. Calls POST /api/v1/snaptrade/connect (optional: pass broker="WEALTHSIMPLE")
// 2. Receives { redirectURI }
// 3. Opens redirectURI in a popup window:
//    window.open(redirectURI, "snaptrade-connect", "width=600,height=700")
// 4. Polls /api/v1/snaptrade/connections every 3s for up to 5 min waiting
//    for a new connection to appear (the webhook creates it)
// 5. On detection: refreshes the page / invalidates SWR cache
```

**Polling Pattern (alternative to WebSocket for this flow):**
```typescript
const pollForConnection = async (knownIds: string[]) => {
  const interval = setInterval(async () => {
    const res = await fetch("/api/v1/snaptrade/connections");
    const { connections } = await res.json();
    const newConn = connections.find((c: { id: string }) => !knownIds.includes(c.id));
    if (newConn) {
      clearInterval(interval);
      // refresh UI
    }
  }, 3000);
  // Auto-clear after 5 minutes
  setTimeout(() => clearInterval(interval), 5 * 60 * 1000);
};
```

#### Add to Settings Navigation

Update `apps/web/app/(dashboard)/settings/page.tsx` or the settings layout to include a "Brokerage" tab linking to `/settings/brokerage`.

---

### 3.13 Live Mode Visual Distinction

This is critical for safety — users must always know when they are in live mode.

#### Orange Badge System

**`apps/web/components/layout/LiveModeBanner.tsx`**
```typescript
// Shown at the top of every page when mode === "live"
// Uses a fixed/sticky orange banner: "⚠ LIVE TRADING — Orders placed here use real money"
// Dismissable per session but re-appears on page reload
```

**Update `AccountSwitcher`** component (in `components/layout/`):
- Sandbox: blue `<Badge variant="outline">SANDBOX</Badge>`
- Live: orange/destructive `<Badge variant="destructive">LIVE</Badge>`

#### Order Ticket Confirmation Dialog

In `components/trading/OrderTicket.tsx`, add a second confirmation step when `account.mode === "LIVE"`:

```typescript
// Before submitting, if live mode, show:
<AlertDialog>
  <AlertDialogHeader>
    <AlertDialogTitle>Confirm Live Order</AlertDialogTitle>
    <AlertDialogDescription>
      You are placing a REAL order that will use actual funds in your Wealthsimple account.
      
      {side} {qty} shares of {symbol} @ {orderType === "MARKET" ? "Market Price" : `$${limitPrice}`}
      
      This action cannot be undone once submitted to the brokerage.
    </AlertDialogDescription>
  </AlertDialogHeader>
  <AlertDialogFooter>
    <AlertDialogCancel>Go Back</AlertDialogCancel>
    <AlertDialogAction className="bg-orange-600 hover:bg-orange-700">
      Place Live Order
    </AlertDialogAction>
  </AlertDialogFooter>
</AlertDialog>
```

#### Live Account in AccountSwitcher

Update the account switcher dropdown to show a visual indicator:
```typescript
// In AccountSwitcher items:
{account.mode === "LIVE" && (
  <span className="ml-auto text-xs font-semibold text-orange-500 uppercase tracking-wide">
    Live
  </span>
)}
```

#### Cancel Order Confirmation (Live)

In `OrderBlotter`, wrap the cancel action for LIVE orders in an `AlertDialog` confirming the cancellation request will be sent to the brokerage.

---

## 4. Data Flow Diagrams

### OAuth Connection Flow
```
User                Browser               API               SnapTrade             DB
 │                     │                   │                    │                  │
 │  Click "Connect"    │                   │                    │                  │
 │────────────────────►│                   │                    │                  │
 │                     │  POST /snaptrade  │                    │                  │
 │                     │     /connect      │                    │                  │
 │                     │──────────────────►│                    │                  │
 │                     │                   │  registerUser()    │                  │
 │                     │                   │───────────────────►│                  │
 │                     │                   │                    │  Create pending  │
 │                     │                   │                    │  SnapTradeCxn ──►│
 │                     │                   │  loginUser()       │                  │
 │                     │                   │───────────────────►│                  │
 │                     │  {redirectURI}    │                    │                  │
 │                     │◄──────────────────│                    │                  │
 │                     │                   │                    │                  │
 │  open(redirectURI)  │                   │                    │                  │
 │────────────────────►│                   │                    │                  │
 │  [OAuth in popup]   │                   │                    │                  │
 │                     │                   │  Webhook POST      │                  │
 │                     │                   │◄───────────────────│                  │
 │                     │                   │  CONNECTION_ADDED  │                  │
 │                     │                   │  Update pending ──────────────────────►
 │                     │                   │  Create LIVE acct ─────────────────────►
 │                     │                   │  Sync positions ──────────────────────►
 │  Poll detects new   │                   │                    │                  │
 │  connection         │◄──────────────────│                    │                  │
```

### Live Order Placement Flow
```
POST /api/v1/orders
        │
        ▼
 resolveAccount()  ──►  LIVE Account (externalAcctId set)
        │
        ▼
 Create Order (PENDING_NEW) in DB
        │
        ▼
 liveOrderEngine.processNewOrder()
        │
        ├──► Update Order → ACCEPTED
        │
        ├──► snapTradeService.placeOrder()
        │         │
        │         ├──► SDK.trading.getOrderImpact()  ──► SnapTrade validates
        │         │
        │         └──► SDK.trading.placeOrder()      ──► Brokerage receives order
        │
        ├──► Update Order → OPEN + externalOrderId
        │
        ▼
 [async] SnapTrade webhook: ORDER_EXECUTED
        │
        ▼
 handleOrderExecuted()
        │
        ▼
 Update Order → FILLED + filledQty + filledAvgPrice
```

---

## 5. File Tree Delta

Files to **create** (🆕) and **modify** (✏️):

```
apps/web/
├── lib/
│   ├── crypto.ts                                          🆕  AES-256-GCM encrypt/decrypt
│   ├── services/
│   │   └── snaptrade.ts                                   🆕  SnapTradeService wrapper
│   ├── trading/
│   │   ├── live-order-engine.ts                           🆕  LiveOrderEngine
│   │   ├── live-account-syncer.ts                         🆕  Background 5-min sync
│   │   ├── fill-engine.ts                                 ✏️  (no change needed)
│   │   └── order-monitor.ts                               ✏️  (no change needed)
│   └── auth/
│       └── resolve-account.ts                             ✏️  Drop SANDBOX filter from cookie path
│
├── app/
│   ├── api/
│   │   ├── v1/
│   │   │   ├── snaptrade/
│   │   │   │   ├── connect/
│   │   │   │   │   └── route.ts                           🆕  OAuth URL generation
│   │   │   │   └── connections/
│   │   │   │       ├── route.ts                           🆕  GET list connections
│   │   │   │       └── [id]/
│   │   │   │           ├── route.ts                       🆕  DELETE disconnect
│   │   │   │           └── sync/
│   │   │   │               └── route.ts                   🆕  POST force sync
│   │   │   └── orders/
│   │   │       ├── route.ts                               ✏️  Add live engine routing
│   │   │       └── [id]/
│   │   │           └── route.ts                           ✏️  Live cancel/replace
│   │   └── webhooks/
│   │       └── snaptrade/
│   │           └── route.ts                               🆕  Webhook event handler
│   │
│   └── (dashboard)/
│       └── settings/
│           └── brokerage/
│               └── page.tsx                               🆕  Brokerage connection UI
│
├── components/
│   ├── settings/
│   │   ├── ConnectionCard.tsx                             🆕  Brokerage connection card
│   │   └── ConnectBrokerageButton.tsx                     🆕  OAuth popup + polling
│   ├── layout/
│   │   └── LiveModeBanner.tsx                             🆕  Orange live mode warning
│   └── trading/
│       └── OrderTicket.tsx                                ✏️  Live confirmation dialog
│
├── instrumentation.ts                                     ✏️  Register live syncer
│
└── prisma/
    └── schema.prisma                                      ✏️  Index + comment on secret field
```

---

## 6. Environment Variables

Add to `apps/web/.env` (and `.env.example`):

```bash
# SnapTrade Live Trading
SNAPTRADE_CLIENT_ID=""        # From SnapTrade developer dashboard
SNAPTRADE_CONSUMER_KEY=""     # HMAC signing key — treat as a secret

# Encryption for snapTradeUserSecret at rest
ENCRYPTION_KEY=""             # 64-char hex: openssl rand -hex 32
```

**Security notes:**
- `SNAPTRADE_CONSUMER_KEY` is used both for signing API requests AND for verifying webhook signatures. Keep it out of client bundles — it is server-only.
- `ENCRYPTION_KEY` must never be rotated without first decrypting and re-encrypting all stored secrets. Document this operational constraint clearly.
- Add both vars to your deployment environment (Vercel env vars / Railway secrets) before going live.

---

## 7. Dependency Install

```bash
cd apps/web
pnpm add snaptrade-typescript-sdk
```

That is the only new runtime dependency. The `crypto` module used for AES encryption is built into Node.js.

---

## 8. Testing Checklist

### Manual QA (per-ticket)

| # | Scenario | Expected Result |
|---|----------|----------------|
| 1 | Click "Connect Brokerage" → popup opens | SnapTrade portal loads in popup |
| 2 | Complete OAuth in popup with Wealthsimple sandbox | Popup closes, new connection card appears within ~5s |
| 3 | Switch to the live account in AccountSwitcher | Orange LIVE badge appears, LiveModeBanner is shown |
| 4 | Place a market order | Confirmation dialog appears; on confirm, order submits; appears in blotter as OPEN |
| 5 | SnapTrade fills the order (sandbox test mode) | Webhook fires, order status updates to FILLED |
| 6 | Cancel an OPEN live order | AlertDialog appears; on confirm, order canceled at brokerage |
| 7 | Click "Sync Now" on ConnectionCard | Last synced timestamp updates; positions refresh |
| 8 | Disconnect brokerage | ConnectionCard disappears; live account deactivated |
| 9 | Navigate to sandbox account | Blue badge, no LiveModeBanner |
| 10 | `ENCRYPTION_KEY` missing → app startup | Startup throws, not just a silent null |

### Unit Tests to Add

**`lib/crypto.test.ts`**
```typescript
// 1. encrypt + decrypt roundtrip
// 2. Different IV each call (same plaintext → different ciphertext)
// 3. Tampered ciphertext throws on decrypt
```

**`lib/services/snaptrade.test.ts`**
```typescript
// 1. ensureUser creates pending record when none exists
// 2. ensureUser returns existing record without creating duplicate
// 3. mapSnapTradeOrderStatus covers all variants
```

**`lib/trading/live-order-engine.test.ts`**
```typescript
// 1. LIVE account routes to snapTradeService.placeOrder
// 2. Non-LIVE account throws rather than calling SnapTrade
// 3. SnapTrade error → order marked REJECTED
```

---

## 9. Implementation Order & Dependency Graph

Build in this sequence to avoid circular dependencies or blocked work:

```mermaid
graph TD
    A[3.1 crypto.ts]:::accent0
    B[3.2 SnapTradeService]:::accent1
    C[3.3 DB Migration]:::accent2
    D[3.7 LiveOrderEngine]:::accent1
    E[3.11 resolveAccount update]:::accent2
    F[3.4 Connect Endpoint]:::accent3
    G[3.5 Webhook Handler]:::accent3
    H[3.6 Connections API]:::accent3
    I[3.8 Order Route Integration]:::accent4
    J[3.9 Live Cancel & Replace]:::accent4
    K[3.10 Background Syncer]:::accent4
    L[3.12 Brokerage Settings UI]:::accent5
    M[3.13 Live Mode Visual Distinction]:::accent5

    A --> B
    B --> D
    B --> F
    B --> G
    B --> H
    B --> K
    C --> B
    D --> I
    D --> J
    E --> I
    F --> L
    G --> L
    H --> L
    I --> M
    K --> L
```

**Week 11 focus:** Tasks 3.1 → 3.6 (foundation: encryption, service, DB, API endpoints).  
**Week 12 focus:** Tasks 3.7 → 3.11 (order lifecycle: engines, routes, background sync).  
**Week 13 focus:** Tasks 3.12 → 3.13 + QA (UI, visual safety, end-to-end testing).

---

## Key Design Decisions

### Why AES-256-GCM over bcrypt for the user secret?
The secret must be **recoverable** (SnapTrade requires it on every API call), so one-way hashing like bcrypt is not suitable. AES-256-GCM is authenticated encryption — it detects tampering (via the auth tag) while still allowing decryption.

### Why not store the IV separately in the DB?
The IV is prepended to the ciphertext in the stored string (`iv:authTag:ciphertext`). This is the standard approach — the IV does not need to be secret, only unique per encryption. A single column keeps the DB schema clean.

### Why the two-step impact → commit for live orders?
SnapTrade's `getOrderImpact` validates the order against the actual brokerage account (buying power, lot sizes, market hours) before committing. This surfaces brokerage-specific rejection reasons before writing to our DB, allowing cleaner error messages to the user.

### Why mirror live orders in the local DB?
Without local mirroring, the order history and portfolio pages would need to live-query SnapTrade on every load, adding latency and API cost. Webhooks keep the mirror fresh, and the background sync catches any missed events.

### Why poll for OAuth completion instead of a callback URL?
A callback URL requires a publicly accessible endpoint during development and adds CSRF concerns. Polling from the frontend window that opened the popup is simpler, works on localhost, and the ~3s polling interval is imperceptible to the user.
