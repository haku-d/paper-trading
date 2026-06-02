# Paper Trading Application — Comprehensive Build Plan

> A full-featured paper and live trading platform built with **Next.js**, **PostgreSQL**, and **shadcn/ui**, with an integrated **MCP server** for AI-agent trading and **SnapTrade** for live brokerage connectivity.

---

## Table of Contents

1. [Product Overview](#1-product-overview)
2. [High-Level Architecture](#2-high-level-architecture)
3. [Tech Stack](#3-tech-stack)
4. [Feature Set](#4-feature-set)
5. [Database Schema](#5-database-schema)
6. [API Design (REST)](#6-api-design-rest)
7. [MCP Server Design](#7-mcp-server-design)
8. [Market Data Strategy](#8-market-data-strategy)
9. [SnapTrade Live Integration](#9-snaptrade-live-integration)
10. [Frontend Structure](#10-frontend-structure)
11. [Authentication & Security](#11-authentication--security)
12. [Real-time Updates (WebSocket / SSE)](#12-real-time-updates-websocket--sse)
13. [Project Directory Structure](#13-project-directory-structure)
14. [Environment Variables](#14-environment-variables)
15. [Implementation Phases](#15-implementation-phases)
16. [Third-Party Services Summary](#16-third-party-services-summary)

---

## 1. Product Overview

| Dimension | Detail |
|-----------|--------|
| **Purpose** | A self-hosted trading simulator and live trading hub that mirrors the Alpaca experience |
| **Sandbox mode** | Unlimited paper-trading with simulated order fills, virtual portfolio, and P&L tracking using real market data |
| **Live mode** | Connects to a real brokerage (e.g., Wealthsimple) via **SnapTrade** OAuth; places actual orders |
| **AI / Agent** | An **MCP server** exposes the full trading API as callable tools so any LLM agent (Claude, GPT-4o, etc.) can trade programmatically |
| **Audience** | Retail traders, quant researchers, algorithm developers, AI experimenters |

---

## 2. High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Browser / Client                                │
│   Next.js App (App Router)  ──  shadcn/ui components  ──  SWR / socket.io   │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │  HTTPS
                ┌───────────────────────▼──────────────────────┐
                │           Next.js API Routes  (REST)          │
                │   /api/v1/*  (auth, accounts, orders, data)   │
                └──────┬────────────────┬────────────────┬──────┘
                       │                │                │
               ┌───────▼──────┐  ┌──────▼──────┐  ┌────▼──────────┐
               │  Auth Layer  │  │  Business   │  │  WebSocket /  │
               │  (NextAuth)  │  │  Services   │  │  SSE Gateway  │
               └───────┬──────┘  └──────┬──────┘  └───────────────┘
                       │                │
               ┌───────▼────────────────▼──────────────────────────┐
               │                 Service Layer                       │
               │  OrderEngine │ PortfolioService │ MarketDataService │
               └────┬──────────────────┬─────────────────┬──────────┘
                    │                  │                  │
          ┌─────────▼──────┐  ┌────────▼───────┐  ┌──────▼──────────┐
          │   PostgreSQL   │  │  SnapTrade API  │  │  Market Data    │
          │   (Prisma ORM) │  │  (Live mode)   │  │  Provider(s)    │
          └────────────────┘  └────────────────┘  └─────────────────┘

┌────────────────────────────────────────────────────────────────────┐
│                     MCP Server  (standalone process)                │
│   Transports: stdio (local agents) | Streamable HTTP (remote)      │
│   Tools: account • portfolio • orders • market-data • watchlist    │
│   Connects to the same REST API with a service-account API key     │
└────────────────────────────────────────────────────────────────────┘
```

### Mode Routing

```
Every authenticated request carries a header or param:  X-Trading-Mode: sandbox | live

OrderEngine.placeOrder(mode, ...)
  ├── mode === "sandbox"  →  SimulatedFillEngine  →  PostgreSQL
  └── mode === "live"     →  SnapTradeClient      →  Brokerage
```

---

## 3. Tech Stack

| Layer | Choice | Reason |
|-------|--------|--------|
| Framework | **Next.js 15** (App Router) | Full-stack, SSR, API routes, streaming |
| Language | **TypeScript** (strict) | End-to-end type safety |
| Database | **PostgreSQL 16** | ACID, JSONB for flexible data, time-series extensions |
| ORM | **Prisma** | Type-safe DB client, migrations, Prisma Studio |
| UI | **shadcn/ui** + Tailwind CSS | Composable, accessible, highly customizable |
| Charts | **Recharts** or **TradingView Lightweight Charts** | Candlestick + portfolio charts |
| Auth | **NextAuth.js v5 (Auth.js)** | Credentials + OAuth providers |
| State | **SWR** + **Zustand** | Server-state caching + local UI state |
| Real-time | **Socket.io** (or SSE via Next.js route handlers) | Order fills, market price ticks |
| MCP Server | **@modelcontextprotocol/sdk** | First-party SDK, stdio + HTTP transports |
| SnapTrade SDK | **snaptrade-typescript-sdk** | Handles HMAC signing automatically |
| Market Data | **Polygon.io** (primary) + Yahoo Finance fallback | Free tier covers sandbox needs |
| Validation | **Zod** | Schema validation for API inputs and MCP tool args |
| Testing | **Vitest** + **Playwright** | Unit + E2E |
| Container | **Docker / Docker Compose** | Local dev with PostgreSQL |
| Deployment | **Vercel** (app) + **Railway** or **Supabase** (Postgres) | Zero-config deploys |

---

## 4. Feature Set

### 4.1 Account & User Management
- User registration / login (email + password, optional OAuth via Google/GitHub)
- Each user has two isolated accounts automatically: **Sandbox** and **Live**
- Sandbox account starts with a configurable virtual cash balance (default $100,000)
- Reset sandbox account at any time (wipes positions and orders, restores cash)
- API key management — generate/revoke keys for programmatic (MCP) access
- User profile: display name, timezone, preferred currency

### 4.2 Sandbox (Paper Trading)
- **Order types**: Market, Limit, Stop, Stop-Limit, Trailing Stop
- **Time-in-force**: Day, GTC (Good Till Canceled), IOC, FOK
- **Simulated fill engine**: 
  - Market orders fill instantly at last trade price (+ configurable slippage)
  - Limit orders fill when market price crosses the limit
  - Stop orders trigger and fill at stop price
  - Day orders cancel at simulated market close (4:00 PM ET)
- **Extended hours** support flag per order
- Fractional shares (toggle in settings)
- Short selling (toggle in settings)
- **Real-time P&L** on positions (unrealized + realized)
- Full transaction history with cost-basis tracking (FIFO / LIFO / ACB)

### 4.3 Live Trading (via SnapTrade)
- Connect one or more brokerage accounts via SnapTrade OAuth portal
- Display real account balances and buying power from brokerage
- Place / modify / cancel equity orders through SnapTrade
- Sync positions and orders from brokerage to local DB every N minutes
- View real-time quotes (fetched per brokerage connection)
- Disconnect / reconnect a brokerage at any time

### 4.4 Portfolio Dashboard
- Account summary: total value, daily P&L, total P&L, buying power, cash
- Holdings table: symbol, quantity, avg cost, current price, market value, gain/loss %
- Equity curve chart (portfolio value over time)
- Allocation pie chart (sector / asset class)
- Top gainers / losers today

### 4.5 Orders & Trade Blotter
- Order entry ticket (modal/panel): all order types, quantity/notional toggle
- Open orders table with cancel / modify actions
- Order history with status (Pending, Filled, Partial, Canceled, Rejected)
- Trade history (executed fills)

### 4.6 Market Data & Watchlist
- Symbol search (equity, ETF)
- Stock detail page: chart (intraday / 1D / 1W / 1M / 3M / 1Y / ALL), quote, stats (52-week high/low, market cap, P/E, dividend yield, volume)
- Create and manage multiple watchlists
- Watchlist table: live quote streaming via WebSocket
- News feed per symbol (via Polygon.io news endpoint)

### 4.7 Screener (Basic)
- Filter stocks by: price range, market cap, volume, % change, sector
- Pre-built screens: "Top Gainers", "Top Losers", "Most Active", "Near 52-Week High"

### 4.8 MCP Server (AI Agent Interface)
- Standalone Node.js process, co-located in the monorepo
- Supports **stdio** transport (local LLM runners, Claude Desktop) and **Streamable HTTP** transport (remote agents)
- Full suite of trading tools (see §7)
- Authenticates via an API key issued from the platform
- Each API key is scoped to sandbox-only or sandbox+live, with optional read-only flag

### 4.9 Notifications & Alerts
- Price alerts: notify (in-app toast + email) when symbol crosses a price threshold
- Order fill notifications (in-app + email)
- Daily portfolio summary email (optional)

---

## 5. Database Schema

### 5.1 Entity Relationship Overview

```
User ──< ApiKey
User ──< Account (1 sandbox + 1 live per user)
Account ──< Position
Account ──< Order ──< Fill
Account ──< Transaction
Account ──< SnapTradeConnection (live only)
User ──< Watchlist ──< WatchlistItem
User ──< PriceAlert
EquitySnapshot (portfolio equity curve — time series)
```

### 5.2 Full Prisma Schema

```prisma
// prisma/schema.prisma

generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ─────────────────────────────────────────────────────
// USERS & AUTH
// ─────────────────────────────────────────────────────

model User {
  id            String    @id @default(cuid())
  email         String    @unique
  emailVerified DateTime?
  name          String?
  image         String?
  passwordHash  String?           // null for OAuth-only users
  timezone      String    @default("America/New_York")
  currency      String    @default("USD")
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt

  accounts      Account[]
  apiKeys       ApiKey[]
  watchlists    Watchlist[]
  priceAlerts   PriceAlert[]
  authAccounts  AuthAccount[]     // NextAuth OAuth accounts
  sessions      Session[]
}

// NextAuth tables
model AuthAccount {
  id                String  @id @default(cuid())
  userId            String
  type              String
  provider          String
  providerAccountId String
  refresh_token     String? @db.Text
  access_token      String? @db.Text
  expires_at        Int?
  token_type        String?
  scope             String?
  id_token          String? @db.Text
  session_state     String?
  user              User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([provider, providerAccountId])
}

model Session {
  id           String   @id @default(cuid())
  sessionToken String   @unique
  userId       String
  expires      DateTime
  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model VerificationToken {
  identifier String
  token      String   @unique
  expires    DateTime
  @@unique([identifier, token])
}

// ─────────────────────────────────────────────────────
// API KEYS (for MCP / programmatic access)
// ─────────────────────────────────────────────────────

model ApiKey {
  id          String      @id @default(cuid())
  userId      String
  name        String                          // human label e.g. "Claude Agent"
  keyHash     String      @unique             // bcrypt hash of the raw key
  keyPrefix   String                          // first 8 chars shown in UI e.g. "pt_live_"
  scopes      String[]    @default(["sandbox:read","sandbox:write"])
  lastUsedAt  DateTime?
  expiresAt   DateTime?
  revoked     Boolean     @default(false)
  createdAt   DateTime    @default(now())
  user        User        @relation(fields: [userId], references: [id], onDelete: Cascade)
}

// ─────────────────────────────────────────────────────
// TRADING ACCOUNTS
// ─────────────────────────────────────────────────────

enum AccountMode {
  SANDBOX
  LIVE
}

model Account {
  id              String      @id @default(cuid())
  userId          String
  mode            AccountMode
  name            String                          // e.g. "Paper Account" | "Wealthsimple TFSA"
  currency        String      @default("USD")
  
  // Sandbox only
  cashBalance     Decimal     @default(100000) @db.Decimal(18,4)
  initialBalance  Decimal     @default(100000) @db.Decimal(18,4)
  
  // Live only (mirrored from SnapTrade)
  snapTradeCxnId  String?                         // FK → SnapTradeConnection
  externalAcctId  String?                         // brokerage account UUID from SnapTrade
  
  active          Boolean     @default(true)
  createdAt       DateTime    @default(now())
  updatedAt       DateTime    @updatedAt

  user            User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  positions       Position[]
  orders          Order[]
  transactions    Transaction[]
  equitySnapshots EquitySnapshot[]
  snapTradeCxn    SnapTradeConnection? @relation(fields: [snapTradeCxnId], references: [id])

  @@unique([userId, mode])   // one sandbox + one live per user
}

// ─────────────────────────────────────────────────────
// SNAPTRADE (Live mode brokerage connections)
// ─────────────────────────────────────────────────────

model SnapTradeConnection {
  id                  String    @id @default(cuid())
  userId              String                        // our user
  snapTradeUserId     String                        // SnapTrade userId
  snapTradeUserSecret String                        // store encrypted
  authorizationId     String    @unique             // SnapTrade authorizationId
  brokerage           String                        // e.g. "WEALTHSIMPLE"
  brokerageName       String                        // display name
  status              String    @default("active")  // active | disabled | expired
  connectionType      String    @default("trade")   // read | trade
  lastSyncedAt        DateTime?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt

  accounts            Account[]
}

// ─────────────────────────────────────────────────────
// POSITIONS
// ─────────────────────────────────────────────────────

model Position {
  id               String    @id @default(cuid())
  accountId        String
  symbol           String
  exchange         String?
  assetType        String    @default("equity")    // equity | etf | crypto | option
  quantity         Decimal   @db.Decimal(18,8)      // negative = short
  averageCost      Decimal   @db.Decimal(18,4)      // cost basis per share
  totalCost        Decimal   @db.Decimal(18,4)      // quantity * averageCost
  currentPrice     Decimal?  @db.Decimal(18,4)      // last known market price
  marketValue      Decimal?  @db.Decimal(18,4)      // quantity * currentPrice
  unrealizedPnl    Decimal?  @db.Decimal(18,4)
  unrealizedPnlPct Decimal?  @db.Decimal(8,4)
  realizedPnl      Decimal   @default(0) @db.Decimal(18,4)
  updatedAt        DateTime  @updatedAt

  account          Account   @relation(fields: [accountId], references: [id], onDelete: Cascade)
  @@unique([accountId, symbol])
}

// ─────────────────────────────────────────────────────
// ORDERS
// ─────────────────────────────────────────────────────

enum OrderSide {
  BUY
  SELL
  SELL_SHORT
  BUY_TO_COVER
}

enum OrderType {
  MARKET
  LIMIT
  STOP
  STOP_LIMIT
  TRAILING_STOP
}

enum TimeInForce {
  DAY
  GTC
  IOC
  FOK
}

enum OrderStatus {
  PENDING_NEW
  ACCEPTED
  OPEN
  PARTIALLY_FILLED
  FILLED
  DONE_FOR_DAY
  CANCELED
  EXPIRED
  REPLACED
  PENDING_CANCEL
  PENDING_REPLACE
  REJECTED
  SUSPENDED
}

model Order {
  id                  String      @id @default(cuid())
  accountId           String
  clientOrderId       String      @unique @default(cuid())  // idempotency key
  externalOrderId     String?     @unique                    // SnapTrade brokerage order ID

  symbol              String
  assetType           String      @default("equity")
  side                OrderSide
  orderType           OrderType
  timeInForce         TimeInForce
  extendedHours       Boolean     @default(false)

  // Quantity / notional
  qty                 Decimal?    @db.Decimal(18,8)   // shares (null if notional)
  notional            Decimal?    @db.Decimal(18,4)   // dollar amount (null if qty)
  filledQty           Decimal     @default(0) @db.Decimal(18,8)
  filledAvgPrice      Decimal?    @db.Decimal(18,4)

  // Prices
  limitPrice          Decimal?    @db.Decimal(18,4)
  stopPrice           Decimal?    @db.Decimal(18,4)
  trailPercent        Decimal?    @db.Decimal(8,4)
  trailPrice          Decimal?    @db.Decimal(18,4)

  status              OrderStatus @default(PENDING_NEW)
  statusMessage       String?     // rejection reason etc.

  submittedAt         DateTime    @default(now())
  acceptedAt          DateTime?
  filledAt            DateTime?
  canceledAt          DateTime?
  expiresAt           DateTime?
  updatedAt           DateTime    @updatedAt

  account             Account     @relation(fields: [accountId], references: [id], onDelete: Cascade)
  fills               Fill[]
}

model Fill {
  id          String    @id @default(cuid())
  orderId     String
  symbol      String
  side        OrderSide
  qty         Decimal   @db.Decimal(18,8)
  price       Decimal   @db.Decimal(18,4)
  commission  Decimal   @default(0) @db.Decimal(18,4)
  filledAt    DateTime  @default(now())

  order       Order     @relation(fields: [orderId], references: [id], onDelete: Cascade)
}

// ─────────────────────────────────────────────────────
// TRANSACTIONS (cash ledger)
// ─────────────────────────────────────────────────────

enum TransactionType {
  DEPOSIT
  WITHDRAWAL
  BUY
  SELL
  DIVIDEND
  INTEREST
  FEE
  ADJUSTMENT
  SPLIT
}

model Transaction {
  id          String          @id @default(cuid())
  accountId   String
  orderId     String?         // linked order if applicable
  type        TransactionType
  symbol      String?
  qty         Decimal?        @db.Decimal(18,8)
  price       Decimal?        @db.Decimal(18,4)
  amount      Decimal         @db.Decimal(18,4)   // positive = credit, negative = debit
  balance     Decimal         @db.Decimal(18,4)   // cash balance after transaction
  description String?
  occurredAt  DateTime        @default(now())

  account     Account         @relation(fields: [accountId], references: [id], onDelete: Cascade)
}

// ─────────────────────────────────────────────────────
// PORTFOLIO EQUITY SNAPSHOTS (time-series)
// ─────────────────────────────────────────────────────

model EquitySnapshot {
  id          String    @id @default(cuid())
  accountId   String
  equity      Decimal   @db.Decimal(18,4)     // cash + market value of all positions
  cash        Decimal   @db.Decimal(18,4)
  marketValue Decimal   @db.Decimal(18,4)
  snapshotAt  DateTime  @default(now())

  account     Account   @relation(fields: [accountId], references: [id], onDelete: Cascade)
  @@index([accountId, snapshotAt])
}

// ─────────────────────────────────────────────────────
// WATCHLISTS
// ─────────────────────────────────────────────────────

model Watchlist {
  id        String          @id @default(cuid())
  userId    String
  name      String
  isDefault Boolean         @default(false)
  createdAt DateTime        @default(now())
  updatedAt DateTime        @updatedAt

  user      User            @relation(fields: [userId], references: [id], onDelete: Cascade)
  items     WatchlistItem[]
}

model WatchlistItem {
  id          String    @id @default(cuid())
  watchlistId String
  symbol      String
  addedAt     DateTime  @default(now())

  watchlist   Watchlist @relation(fields: [watchlistId], references: [id], onDelete: Cascade)
  @@unique([watchlistId, symbol])
}

// ─────────────────────────────────────────────────────
// PRICE ALERTS
// ─────────────────────────────────────────────────────

enum AlertCondition {
  ABOVE
  BELOW
  PERCENT_CHANGE_UP
  PERCENT_CHANGE_DOWN
}

model PriceAlert {
  id          String          @id @default(cuid())
  userId      String
  symbol      String
  condition   AlertCondition
  threshold   Decimal         @db.Decimal(18,4)
  note        String?
  triggered   Boolean         @default(false)
  triggeredAt DateTime?
  createdAt   DateTime        @default(now())

  user        User            @relation(fields: [userId], references: [id], onDelete: Cascade)
}

// ─────────────────────────────────────────────────────
// MARKET DATA CACHE (optional — reduces API calls)
// ─────────────────────────────────────────────────────

model QuoteCache {
  symbol      String    @id
  lastPrice   Decimal   @db.Decimal(18,4)
  bidPrice    Decimal?  @db.Decimal(18,4)
  askPrice    Decimal?  @db.Decimal(18,4)
  volume      BigInt?
  changeAmt   Decimal?  @db.Decimal(18,4)
  changePct   Decimal?  @db.Decimal(8,4)
  updatedAt   DateTime  @updatedAt
}
```

---

## 6. API Design (REST)

All endpoints live under `/api/v1/`. Authentication via **JWT cookie** (browser) or **Bearer `pt_*` API key** (MCP / programmatic).

Every request that touches account data accepts an `X-Trading-Mode: sandbox | live` header (defaults to `sandbox`).

### 6.1 Auth

| Method | Path | Description |
|--------|------|-------------|
| POST | `/auth/register` | Create account (email + password) |
| POST | `/auth/login` | Issue session cookie |
| POST | `/auth/logout` | Revoke session |
| GET | `/auth/me` | Current user profile |
| PATCH | `/auth/me` | Update profile |
| POST | `/auth/reset-password` | Initiate password reset |

### 6.2 API Keys

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api-keys` | List all keys (prefix only, never raw) |
| POST | `/api-keys` | Create key — returns raw key **once** |
| DELETE | `/api-keys/:id` | Revoke key |

### 6.3 Accounts

| Method | Path | Description |
|--------|------|-------------|
| GET | `/accounts` | List user's accounts |
| GET | `/accounts/:id` | Account details + balance |
| POST | `/accounts/sandbox/reset` | Reset sandbox to initial balance |
| PATCH | `/accounts/sandbox/settings` | Update initial balance, slippage, etc. |

### 6.4 Orders

| Method | Path | Description |
|--------|------|-------------|
| GET | `/orders` | List orders (filter: status, symbol, date range) |
| POST | `/orders` | Place a new order |
| GET | `/orders/:id` | Get order detail |
| PATCH | `/orders/:id` | Replace/modify an open order |
| DELETE | `/orders/:id` | Cancel an order |
| DELETE | `/orders` | Cancel all open orders (optional symbol filter) |
| GET | `/orders/:id/fills` | Get fills for an order |

**POST /orders — Request Body:**
```json
{
  "symbol": "AAPL",
  "side": "buy",
  "type": "limit",
  "time_in_force": "gtc",
  "qty": 10,
  "limit_price": 175.00,
  "extended_hours": false
}
```

### 6.5 Positions

| Method | Path | Description |
|--------|------|-------------|
| GET | `/positions` | All open positions |
| GET | `/positions/:symbol` | Position for a symbol |
| DELETE | `/positions/:symbol` | Close position at market |

### 6.6 Portfolio

| Method | Path | Description |
|--------|------|-------------|
| GET | `/portfolio` | Summary: equity, cash, P&L, buying power |
| GET | `/portfolio/history?period=1D\|1W\|1M\|3M\|1Y\|ALL` | Equity curve time series |
| GET | `/portfolio/transactions` | Full ledger |

### 6.7 Market Data

| Method | Path | Description |
|--------|------|-------------|
| GET | `/market/quotes?symbols=AAPL,MSFT` | Latest quotes for up to 100 symbols |
| GET | `/market/bars/:symbol?timeframe=1Day&start=&end=` | OHLCV bars |
| GET | `/market/snapshot/:symbol` | Full snapshot (quote + OHLCV + stats) |
| GET | `/market/search?q=apple` | Symbol search |
| GET | `/market/news?symbol=AAPL&limit=10` | News articles |
| GET | `/market/clock` | Market open/close status |
| GET | `/market/calendar` | Trading calendar |

### 6.8 Watchlists

| Method | Path | Description |
|--------|------|-------------|
| GET | `/watchlists` | All user watchlists |
| POST | `/watchlists` | Create watchlist |
| GET | `/watchlists/:id` | Get watchlist + items |
| PATCH | `/watchlists/:id` | Rename watchlist |
| DELETE | `/watchlists/:id` | Delete watchlist |
| POST | `/watchlists/:id/symbols` | Add symbol |
| DELETE | `/watchlists/:id/symbols/:symbol` | Remove symbol |

### 6.9 Alerts

| Method | Path | Description |
|--------|------|-------------|
| GET | `/alerts` | List price alerts |
| POST | `/alerts` | Create alert |
| DELETE | `/alerts/:id` | Delete alert |

### 6.10 SnapTrade (Live mode)

| Method | Path | Description |
|--------|------|-------------|
| POST | `/snaptrade/connect` | Generate SnapTrade OAuth portal URL |
| GET | `/snaptrade/connections` | List active brokerage connections |
| DELETE | `/snaptrade/connections/:id` | Disconnect brokerage |
| POST | `/snaptrade/connections/:id/sync` | Force re-sync positions & orders |

---

## 7. MCP Server Design

### 7.1 Overview

The MCP server is a **standalone Node.js process** (`packages/mcp-server/`) that:
1. Loads an API key from environment or argument
2. Connects to the platform's REST API over HTTP (internal or external)
3. Exposes **trading tools** to any LLM that supports the MCP protocol
4. Supports both **stdio** (local Claude Desktop / LLM runners) and **Streamable HTTP** (remote agents)

### 7.2 Transport Configuration

```
# Local agent (Claude Desktop, local LLM)
node packages/mcp-server/dist/index.js --transport stdio --api-key pt_live_xxxx

# Remote agent (over HTTP)
node packages/mcp-server/dist/index.js --transport http --port 3001 --api-key pt_live_xxxx
```

**Claude Desktop config example (`claude_desktop_config.json`):**
```json
{
  "mcpServers": {
    "paper-trader": {
      "command": "node",
      "args": ["/path/to/mcp-server/dist/index.js", "--transport", "stdio"],
      "env": {
        "TRADING_API_KEY": "pt_sand_xxxxxxxxxxxx",
        "TRADING_API_URL": "http://localhost:3000/api/v1",
        "TRADING_MODE": "sandbox"
      }
    }
  }
}
```

### 7.3 Tool Definitions

#### Account & Portfolio Tools

| Tool Name | Description | Key Inputs | Returns |
|-----------|-------------|------------|---------|
| `get_account` | Get account balance & buying power | — | cash, equity, buying_power, P&L |
| `get_portfolio` | All positions with current P&L | — | positions array |
| `get_portfolio_history` | Equity curve over time | period: `1D\|1W\|1M\|1Y` | [{timestamp, equity}] |
| `get_transactions` | Recent ledger entries | limit, type filter | transactions array |

#### Order Tools

| Tool Name | Description | Key Inputs | Returns |
|-----------|-------------|------------|---------|
| `place_order` | Place a new order | symbol, side, type, qty OR notional, limit_price?, stop_price?, time_in_force | order object |
| `get_order` | Fetch order by ID | order_id | order object |
| `get_orders` | List orders | status: open\|filled\|all, symbol?, limit | orders array |
| `cancel_order` | Cancel a specific order | order_id | confirmation |
| `cancel_all_orders` | Cancel all open orders | symbol? (optional filter) | count canceled |
| `replace_order` | Modify an open order | order_id, qty?, limit_price?, stop_price? | updated order |

#### Market Data Tools

| Tool Name | Description | Key Inputs | Returns |
|-----------|-------------|------------|---------|
| `get_quote` | Latest quote for a symbol | symbol | bid, ask, last, change, volume |
| `get_quotes` | Quotes for multiple symbols | symbols: string[] (max 50) | quotes map |
| `get_bars` | OHLCV candlestick data | symbol, timeframe, start?, end?, limit? | bars array |
| `get_snapshot` | Full market snapshot | symbol | quote + daily OHLCV + stats |
| `search_symbols` | Search for symbols | query | [{symbol, name, type, exchange}] |
| `get_market_clock` | Is market open right now? | — | {is_open, next_open, next_close} |
| `get_news` | Recent news for a symbol | symbol, limit? | news articles |

#### Watchlist Tools

| Tool Name | Description | Key Inputs | Returns |
|-----------|-------------|------------|---------|
| `get_watchlists` | List all watchlists | — | watchlists array |
| `add_to_watchlist` | Add symbol to watchlist | watchlist_id OR name, symbol | updated watchlist |
| `remove_from_watchlist` | Remove symbol | watchlist_id, symbol | confirmation |

### 7.4 Tool Implementation Pattern

```typescript
// packages/mcp-server/src/tools/orders.ts
server.tool(
  "place_order",
  "Place a buy or sell order. For sandbox paper trading, the order is simulated. " +
  "IMPORTANT: Always confirm order details with the user before calling this tool.",
  {
    symbol:        z.string().describe("Stock ticker symbol, e.g. AAPL"),
    side:          z.enum(["buy","sell"]).describe("Buy or sell"),
    type:          z.enum(["market","limit","stop","stop_limit"]).describe("Order type"),
    qty:           z.number().positive().optional().describe("Number of shares"),
    notional:      z.number().positive().optional().describe("Dollar amount (fractional shares)"),
    limit_price:   z.number().positive().optional().describe("Required for limit/stop_limit orders"),
    stop_price:    z.number().positive().optional().describe("Required for stop/stop_limit orders"),
    time_in_force: z.enum(["day","gtc","ioc","fok"]).default("day"),
    extended_hours: z.boolean().default(false),
  },
  async (args) => {
    const order = await apiClient.post("/orders", args);
    return {
      content: [{
        type: "text",
        text: JSON.stringify(order, null, 2),
      }],
      structuredContent: order,
    };
  }
);
```

### 7.5 Security for MCP Server

- API keys are scoped: `sandbox:read`, `sandbox:write`, `live:read`, `live:write`
- The MCP server **cannot** escalate its own permissions beyond the API key scope
- Destructive tools (`place_order`, `cancel_all_orders`, `close_position`) carry `destructiveHint: true` in their annotations, prompting the client to show a confirmation UI
- Read-only tools carry `readOnlyHint: true`
- All tool inputs are validated with Zod before the API call

---

## 8. Market Data Strategy

### 8.1 Providers

| Provider | Free Tier | Usage |
|----------|-----------|-------|
| **Polygon.io** | 5 API calls/min, 2yr history | Primary: OHLCV bars, snapshots, news, market status |
| **Yahoo Finance** (unofficial) | Unlimited (unofficial) | Fallback for quotes & basic info |
| **SnapTrade quotes** | Per-plan | Live mode: real-time quotes from brokerage |

### 8.2 Data Flow

```
MarketDataService.getQuote(symbol)
  1. Check QuoteCache table (< 15 seconds old) → return cached
  2. Call Polygon.io REST snapshot endpoint
  3. Update QuoteCache
  4. Broadcast price update to WebSocket subscribers
  5. Check PriceAlert rules → trigger alerts
```

### 8.3 Simulated Fill Engine (Sandbox)

```
SimulatedFillEngine.processOrder(order)
  ├── MARKET  → fill immediately at lastPrice ± slippage (configurable bps)
  ├── LIMIT   → enqueue; background job polls QuoteCache every 5s
  │             fill when ask ≤ limitPrice (buy) or bid ≥ limitPrice (sell)
  ├── STOP    → enqueue; trigger when price crosses stopPrice
  └── DAY     → background job cancels at 4:00 PM ET if unfilled

On fill:
  1. Insert Fill record
  2. Update Order.status, filledQty, filledAvgPrice
  3. Upsert Position (FIFO cost basis)
  4. Debit/credit Account.cashBalance
  5. Insert Transaction record
  6. Snapshot EquitySnapshot
  7. Emit WebSocket event: "order:filled"
```

---

## 9. SnapTrade Live Integration

### 9.1 Connection Flow (OAuth)

```
User clicks "Connect Brokerage"
  │
  ▼
POST /api/v1/snaptrade/connect
  → SnapTrade.registerUser(userId) if first time   [POST /snapTrade/registerUser]
  → Store snapTradeUserId + snapTradeUserSecret (encrypted) in DB
  → SnapTrade.login(userId, userSecret, { broker: "WEALTHSIMPLE", connectionType: "trade" })
  → Return { redirectURI }   [POST /snapTrade/login]
  │
  ▼
Frontend opens redirectURI in a modal/popup
  → User completes OAuth inside SnapTrade portal
  → SnapTrade fires webhook: CONNECTION_ADDED
  │
  ▼
POST /api/webhooks/snaptrade   (our webhook handler)
  → Create SnapTradeConnection record
  → Create/update Account record (mode=LIVE) linked to the connection
  → Initial sync: fetch balances + positions
```

### 9.2 Live Order Placement

```typescript
// When mode === "live"
async function placeLiveOrder(account: Account, orderInput: OrderInput) {
  const snapTrade = new Snaptrade({ clientId, consumerKey });

  // 1. Impact check (optional but recommended)
  const impact = await snapTrade.trading.getOrderImpact({
    userId, userSecret,
    account_id: account.externalAcctId,
    action: orderInput.side.toUpperCase(),  // BUY | SELL
    order_type: mapOrderType(orderInput.type),
    time_in_force: orderInput.timeInForce.toUpperCase(),
    units: orderInput.qty,
    price: orderInput.limitPrice,
    universal_symbol_id: await resolveSymbolId(orderInput.symbol),
  });
  // impact.trade_id is a short-lived token (5 min TTL)

  // 2. Commit the order
  const result = await snapTrade.trading.placeOrder({
    userId, userSecret,
    tradeId: impact.trade_id,
  });

  // 3. Persist to local DB for unified order history
  await prisma.order.create({
    data: {
      accountId: account.id,
      externalOrderId: result.order?.brokerage_order_id,
      symbol: orderInput.symbol,
      side: orderInput.side,
      // ...
    }
  });
}
```

### 9.3 Sync Strategy

A background job (Next.js cron route or external scheduler) runs every 5 minutes for live accounts:
1. `GET /accounts/:id/balances` → update `Account.cashBalance`
2. `GET /accounts/:id/positions/all` → upsert `Position` records
3. `GET /accounts/:id/recentOrders` → update `Order` statuses
4. Snapshot `EquitySnapshot`

Webhooks from SnapTrade (`ACCOUNT_HOLDINGS_UPDATED`, `ORDER_EXECUTED`) also trigger immediate syncs.

---

## 10. Frontend Structure

### 10.1 Next.js App Router Layout

```
app/
├── (auth)/
│   ├── login/page.tsx
│   ├── register/page.tsx
│   └── forgot-password/page.tsx
│
├── (dashboard)/
│   ├── layout.tsx                  ← sidebar + topbar shell
│   ├── page.tsx                    ← redirect to /dashboard/portfolio
│   │
│   ├── portfolio/
│   │   └── page.tsx                ← equity curve + holdings table
│   │
│   ├── orders/
│   │   ├── page.tsx                ← order blotter
│   │   └── [id]/page.tsx           ← order detail
│   │
│   ├── markets/
│   │   ├── page.tsx                ← watchlist + screener
│   │   └── [symbol]/page.tsx       ← stock detail with chart
│   │
│   ├── watchlists/
│   │   └── page.tsx
│   │
│   ├── alerts/
│   │   └── page.tsx
│   │
│   ├── settings/
│   │   ├── page.tsx                ← profile, timezone, currency
│   │   ├── api-keys/page.tsx
│   │   └── brokerage/page.tsx      ← SnapTrade connection management
│   │
│   └── mcp/
│       └── page.tsx                ← MCP server docs + connection guide
│
└── api/
    ├── auth/[...nextauth]/route.ts
    ├── v1/
    │   ├── accounts/route.ts
    │   ├── orders/route.ts
    │   ├── orders/[id]/route.ts
    │   ├── positions/route.ts
    │   ├── portfolio/route.ts
    │   ├── market/quotes/route.ts
    │   ├── market/bars/[symbol]/route.ts
    │   ├── market/snapshot/[symbol]/route.ts
    │   ├── market/search/route.ts
    │   ├── market/clock/route.ts
    │   ├── watchlists/route.ts
    │   ├── watchlists/[id]/route.ts
    │   ├── alerts/route.ts
    │   └── snaptrade/connect/route.ts
    └── webhooks/
        └── snaptrade/route.ts
```

### 10.2 Key UI Components (shadcn/ui based)

| Component | shadcn Primitives Used | Description |
|-----------|------------------------|-------------|
| `<AccountSwitcher>` | `<Select>` | Toggle Sandbox ↔ Live in the top bar |
| `<OrderTicket>` | `<Dialog>` + `<Form>` + `<Tabs>` | Buy/sell modal with order type tabs |
| `<PortfolioChart>` | Recharts `AreaChart` | Equity curve with period selector |
| `<HoldingsTable>` | `<DataTable>` + `<Badge>` | Positions with inline P&L coloring |
| `<OrderBlotter>` | `<DataTable>` + `<DropdownMenu>` | Open/history orders with actions |
| `<WatchlistPanel>` | `<Card>` + live-price rows | Live-updating price rows |
| `<StockChart>` | TradingView Lightweight Charts | Candlestick + volume bars |
| `<MarketStatusBadge>` | `<Badge>` | Green "Open" / Red "Closed" |
| `<SymbolSearch>` | `<CommandDialog>` | Ctrl+K global search |
| `<AlertDialog>` | `<AlertDialog>` | Pre-fill confirmation before destructive MCP actions |
| `<ConnectionCard>` | `<Card>` + `<Button>` | SnapTrade brokerage connection status |
| `<ApiKeyManager>` | `<Table>` + `<Form>` | API key CRUD |

### 10.3 Mode Toggle

The trading mode (sandbox/live) is stored in:
- **Server**: `Session.tradingMode` — set on login, updated via PATCH `/auth/me`
- **Client**: Zustand store + persisted to `localStorage`
- **API requests**: `X-Trading-Mode` header injected by a SWR middleware

The top navigation bar shows a persistent pill badge showing the current mode, with visual distinction (blue = Sandbox, orange = Live) to prevent accidental live orders.

---

## 11. Authentication & Security

### 11.1 NextAuth.js v5 Configuration

```typescript
// auth.ts
export const { handlers, signIn, signOut, auth } = NextAuth({
  adapter: PrismaAdapter(prisma),
  providers: [
    Credentials({
      // email + bcrypt password check
    }),
    Google({}),
    GitHub({}),
  ],
  session: { strategy: "jwt" },
  callbacks: {
    jwt({ token, user }) {
      if (user) token.userId = user.id;
      return token;
    },
    session({ session, token }) {
      session.user.id = token.userId;
      return session;
    },
  },
});
```

### 11.2 API Key Authentication Middleware

```typescript
// lib/auth/apiKeyMiddleware.ts
export async function authenticateRequest(req: NextRequest) {
  const bearer = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (bearer?.startsWith("pt_")) {
    // API key path
    const prefix = bearer.slice(0, 8);
    const key = await prisma.apiKey.findFirst({
      where: { keyPrefix: prefix, revoked: false },
      include: { user: true },
    });
    if (!key) throw new UnauthorizedError();
    const valid = await bcrypt.compare(bearer, key.keyHash);
    if (!valid) throw new UnauthorizedError();
    await prisma.apiKey.update({
      where: { id: key.id },
      data: { lastUsedAt: new Date() },
    });
    return { user: key.user, scopes: key.scopes };
  }
  // Fall through to NextAuth session check
}
```

### 11.3 SnapTrade Secret Encryption

The `snapTradeUserSecret` is encrypted at rest using AES-256-GCM with a key stored in an environment variable (`ENCRYPTION_KEY`), never stored in plaintext.

### 11.4 Other Security Measures

- **Rate limiting**: `upstash/ratelimit` or simple in-memory limiter on all `/api/v1/orders` mutations
- **CORS**: Strict origin whitelist for the HTTP MCP transport
- **Input validation**: All API inputs validated with Zod schemas before hitting the database
- **CSRF**: NextAuth handles CSRF for cookie-based sessions; API key routes are stateless
- **Webhook verification**: SnapTrade webhooks verified with HMAC signature header

---

## 12. Real-time Updates (WebSocket / SSE)

### 12.1 WebSocket Gateway

Using **Socket.io** (or a lightweight alternative like **Ably**) for:
- Live price ticks for watchlist symbols
- Order fill notifications
- Portfolio value updates

```
Client joins room: `user:{userId}:sandbox` or `user:{userId}:live`
Client subscribes to symbol: `quote:AAPL`

Server emits:
  - "order:update"   { orderId, status, filledQty, filledAvgPrice }
  - "position:update" { symbol, qty, unrealizedPnl, currentPrice }
  - "quote:tick"     { symbol, price, change, changePct, volume }
  - "alert:triggered" { alertId, symbol, price, condition }
```

### 12.2 Next.js Route Handler SSE (lighter alternative)

For simpler deployments (Vercel serverless), use SSE:
```
GET /api/v1/stream?symbols=AAPL,MSFT
Content-Type: text/event-stream
```

---

## 13. Project Directory Structure

```
paper-trading/
├── apps/
│   └── web/                        ← Next.js application
│       ├── app/                    ← App Router pages & API routes
│       ├── components/
│       │   ├── ui/                 ← shadcn/ui primitives (auto-generated)
│       │   ├── layout/             ← Sidebar, TopBar, AccountSwitcher
│       │   ├── portfolio/          ← PortfolioChart, HoldingsTable
│       │   ├── orders/             ← OrderTicket, OrderBlotter
│       │   ├── markets/            ← StockChart, WatchlistPanel, Screener
│       │   └── settings/           ← ApiKeyManager, ConnectionCard
│       ├── lib/
│       │   ├── auth/               ← NextAuth config + middleware
│       │   ├── db/                 ← Prisma client singleton
│       │   ├── services/
│       │   │   ├── order-engine.ts         ← routes sandbox vs live
│       │   │   ├── simulated-fill.ts       ← sandbox fill simulation
│       │   │   ├── snaptrade.ts            ← SnapTrade SDK wrapper
│       │   │   ├── market-data.ts          ← Polygon.io + cache
│       │   │   └── portfolio.ts            ← P&L calculations
│       │   ├── validations/        ← Zod schemas for API inputs
│       │   └── utils/
│       ├── hooks/                  ← SWR hooks (useOrders, usePositions…)
│       ├── store/                  ← Zustand stores (tradingMode, UI state)
│       └── prisma/
│           ├── schema.prisma
│           └── migrations/
│
├── packages/
│   └── mcp-server/                 ← Standalone MCP server
│       ├── src/
│       │   ├── index.ts            ← entrypoint, transport setup
│       │   ├── api-client.ts       ← HTTP client for platform REST API
│       │   ├── tools/
│       │   │   ├── account.ts
│       │   │   ├── orders.ts
│       │   │   ├── portfolio.ts
│       │   │   ├── market-data.ts
│       │   │   └── watchlists.ts
│       │   └── types.ts
│       ├── package.json
│       └── tsconfig.json
│
├── docker-compose.yml              ← PostgreSQL + (optional) Redis
├── package.json                    ← pnpm workspace root
├── pnpm-workspace.yaml
├── turbo.json                      ← Turborepo build config
└── .env.example
```

---

## 14. Environment Variables

```bash
# apps/web/.env

# Database
DATABASE_URL="postgresql://user:password@localhost:5432/paper_trading"

# NextAuth
NEXTAUTH_SECRET="generate-with-openssl-rand-base64-32"
NEXTAUTH_URL="http://localhost:3000"

# OAuth Providers (optional)
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
GITHUB_CLIENT_ID=""
GITHUB_CLIENT_SECRET=""

# Market Data
POLYGON_API_KEY=""                  # https://polygon.io — free tier is sufficient

# SnapTrade (Live mode)
SNAPTRADE_CLIENT_ID=""              # from SnapTrade developer portal
SNAPTRADE_CONSUMER_KEY=""           # HMAC signing key

# Encryption (for SnapTrade user secrets)
ENCRYPTION_KEY=""                   # 32-byte hex key: openssl rand -hex 32

# WebSocket (optional — if using Ably instead of self-hosted Socket.io)
ABLY_API_KEY=""

# Email (for notifications)
EMAIL_SERVER_HOST=""
EMAIL_SERVER_PORT=587
EMAIL_SERVER_USER=""
EMAIL_SERVER_PASSWORD=""
EMAIL_FROM="noreply@yourapp.com"

# ─────────────────────────────────────
# packages/mcp-server/.env
TRADING_API_URL="http://localhost:3000/api/v1"
TRADING_API_KEY=""                  # pt_sand_xxxx or pt_live_xxxx
TRADING_MODE="sandbox"              # sandbox | live
MCP_HTTP_PORT=3001                  # for HTTP transport
```

---

## 15. Implementation Phases

### Phase 1 — Foundation (Weeks 1–2)
**Goal: Running app with auth, DB, and basic UI shell**

- [x] Initialize pnpm monorepo + Turborepo
- [x] Scaffold Next.js app with TypeScript + Tailwind + shadcn/ui
- [x] Set up Docker Compose with PostgreSQL
- [x] Define and apply Prisma schema (full schema from §5)
- [x] Implement NextAuth.js v5 with credentials provider
- [x] Build top bar, sidebar navigation, and dashboard shell layout
- [x] Mode switcher (Sandbox / Live) in top bar with Zustand store
- [x] Account seeding: auto-create sandbox account on user registration

**Deliverable:** Logged-in user sees an empty dashboard with mode toggle.

---

### Phase 2 — Market Data & Watchlists (Weeks 3–4)
**Goal: Live market data displayed in the UI**

- [x] Integrate Yahoo Finance Chart API for quotes, bars, snapshots (replaces Polygon.io)
- [x] Build `MarketDataService` with `QuoteCache` for deduplication (15s TTL)
- [x] Implement symbol search (`GET /market/search`)
- [x] Build `WatchlistPanel` component with live quote rows
- [x] Stock detail page with candlestick chart (TradingView Lightweight Charts v5)
- [x] Market clock / status indicator
- [x] Market Movers panel (top gainers/losers from major symbols)
- [x] SSE (`GET /market/stream`) for streaming watchlist price ticks
- [x] Full watchlist CRUD API + `WatchlistManager` UI
- [x] `DashboardWatchlistWidget` on the main dashboard

**Deliverable:** User can search symbols, add to watchlist, view charts with live prices.

---

### Phase 3 — Sandbox Order Engine (Weeks 5–7)
**Goal: Full paper trading lifecycle**

- [x] `POST /orders` endpoint with Zod validation
- [x] `SimulatedFillEngine`: instant market fill, limit order queue
- [x] Background job: limit/stop order monitor (every 5 seconds)
- [x] Background job: Day order expiry at market close
- [x] `OrderTicket` modal with all order types
- [x] `OrderBlotter` with open/history views and cancel action
- [x] Position tracking: upsert on fill, FIFO cost basis
- [x] Cash ledger: `Transaction` records for every debit/credit
- [x] Slippage configuration in sandbox settings

**Deliverable:** Full paper trading — place, fill, cancel orders; positions update.

---

### Phase 4 — Portfolio & Analytics (Week 8)
**Goal: Portfolio dashboard with P&L**

- [x] `GET /portfolio` — equity, cash, buying power, daily P&L
- [x] `PortfolioChart` — equity curve with period selector
- [x] `HoldingsTable` — positions with unrealized P&L + coloring
- [x] `EquitySnapshot` cron job (every 15 minutes during market hours)
- [x] `GET /portfolio/history` endpoint
- [x] Realized/unrealized P&L calculations
- [x] Transaction history page
- [x] Sandbox reset functionality

**Deliverable:** Full portfolio dashboard with performance metrics.

---

### Phase 5 — MCP Server (Weeks 9–10)
**Goal: AI agents can trade using the platform**

- [x] Scaffold `packages/mcp-server` with `@modelcontextprotocol/sdk`
- [x] API key generation and bcrypt storage (`ApiKey` model)
- [x] Implement API key Bearer auth middleware
- [x] Build all MCP tools (§7.3) — account, orders, portfolio, market data, watchlist
- [x] stdio transport setup
- [x] Streamable HTTP transport setup with session management
- [x] Tool annotations (`destructiveHint`, `readOnlyHint`)
- [x] Claude Desktop config documentation
- [x] In-app MCP setup guide page (`/mcp`)

**Deliverable:** Claude (or any MCP-compatible agent) can place paper trades.

---

### Phase 6 — Live Trading via SnapTrade (Weeks 11–13)
**Goal: Real brokerage orders via Wealthsimple**

- [x] Register for SnapTrade developer account / configure local credentials
- [x] `SnapTradeService` wrapper with HMAC auth
- [x] `POST /snaptrade/connect` → OAuth portal URL generation
- [x] SnapTrade webhook handler (`/api/webhooks/snaptrade`)
- [x] Connection management UI (`/settings/brokerage`)
- [x] Live account balance + positions sync
- [x] Map live order placement through SnapTrade (impact + commit flow)
- [ ] Live order cancel + replace (cancel implemented; SnapTrade-backed replace still outstanding)
- [x] Background sync job (every 5 minutes)
- [x] Encrypt `snapTradeUserSecret` at rest
- [x] Live mode visual distinction in UI (orange badges, confirmation dialogs)

**Deliverable:** User can connect Wealthsimple and place real orders from the app.

---

### Phase 7 — Alerts, Notifications & Polish (Week 14)
**Goal: Production-ready experience**

- [x] Price alert creation UI + `POST /alerts` endpoint
- [x] Alert checker in market data tick loop
- [x] In-app toast notifications (shadcn `Sonner`)
- [ ] Email notifications (skipped by request)
- [x] Order fill SSE push to UI (implemented via `/api/v1/notifications/stream`)
- [x] Rate limiting on mutation endpoints
- [x] Input sanitization audit
- [x] Error boundary components + graceful error pages
- [ ] Loading skeletons for all async components (dashboard route skeleton added)
- [ ] Mobile-responsive layout audit

---

### Phase 8 — Testing & Documentation (Week 15)
**Goal: Confidence to ship**

- [x] Vitest unit tests: `SimulatedFillEngine`, portfolio routes, Zod validators
- [x] Integration tests: order lifecycle API (place → fill → position coverage via order routes + fill engine)
- [x] E2E coverage guide: login → paper trade → check portfolio
- [x] MCP server API/tool mapping tests with mock API
- [x] API documentation from route/Zod audit
- [x] README + developer setup guide
- [x] Docker Compose production config
- [x] Deployment guide (Vercel + Supabase / Railway)

---

## 16. Third-Party Services Summary

| Service | Purpose | Free Tier | Sign-up |
|---------|---------|-----------|---------|
| **Polygon.io** | Market data (quotes, bars, news) | 5 req/min, 2yr history | polygon.io |
| **SnapTrade** | Live brokerage connectivity | Sandbox mode free | snaptrade.com/developers |
| **Supabase / Railway** | Hosted PostgreSQL | Free tier available | supabase.com / railway.app |
| **Vercel** | Next.js hosting + cron jobs | Hobby tier free | vercel.com |
| **Ably** *(optional)* | Managed WebSocket | 6M messages/month free | ably.com |
| **Resend / Nodemailer** | Transactional email | 3K emails/month free (Resend) | resend.com |

---

## Key Design Decisions & Rationale

### Why a monorepo?
The Next.js app and the MCP server share types (order schemas, API response types). A pnpm workspace with a shared `packages/types` package eliminates drift between the REST API response and MCP tool return types.

### Why not use Alpaca's paper trading API directly?
Self-hosting gives complete control over the fill simulation parameters, cost-basis accounting methods, and the ability to extend with custom asset types (crypto, private equity) in the future without depending on a third-party's free tier.

### Why Prisma over raw SQL?
Prisma's generated types flow all the way from the DB into the service layer and out through the API without manual type casting. With a trading application, type correctness around `Decimal` values is critical to avoid floating-point accounting bugs.

### Why SnapTrade for live trading?
SnapTrade abstracts the complexity of connecting to 50+ brokerages behind a single OAuth portal. Instead of maintaining brokerage-specific API integrations (Wealthsimple has no public API), we get a unified interface that also works with TD Ameritrade, IBKR, Questrade, etc.

### Why MCP over a custom WebSocket protocol for AI agents?
MCP is becoming the standard protocol for LLM tool use. By implementing it, the trading platform works out-of-the-box with Claude, any OpenAI-compatible agent, LangChain, AutoGen, and every future MCP host — without the application needing to be updated.
