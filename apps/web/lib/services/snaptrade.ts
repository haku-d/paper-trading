import { Snaptrade } from "snaptrade-typescript-sdk";
import { prisma } from "@/lib/db";
import { encrypt, decrypt } from "@/lib/crypto";

// Singleton SDK factory — credentials come from env vars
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
   * Stores encrypted userSecret in DB under a pending connection record.
   */
  async ensureUser(
    userId: string,
  ): Promise<{ snapUserId: string; userSecret: string }> {
    // Only use active/pending credentials — never reuse credentials from a removed connection.
    const existing = await prisma.snapTradeConnection.findFirst({
      where: { userId, status: { not: "removed" } },
      orderBy: { createdAt: "desc" },
    });
    if (existing) {
      return {
        snapUserId: existing.snapTradeUserId,
        userSecret: await decrypt(existing.snapTradeUserSecret),
      };
    }

    const sdk = getSdk();
    const res = await sdk.authentication.registerSnapTradeUser({ userId });

    const snapUserId: string = (res.data as Record<string, unknown>)
      .userId as string;
    const userSecret: string = (res.data as Record<string, unknown>)
      .userSecret as string;

    if (!snapUserId || !userSecret) {
      throw new Error(
        "SnapTrade registration returned empty userId or userSecret",
      );
    }

    // Create a pending record; will be updated to "active" by the CONNECTION_ADDED webhook.
    // Upsert by authorizationId so that a previously removed record (which keeps the unique
    // authorizationId: `pending-${userId}`) is overwritten rather than causing a constraint error.
    await prisma.snapTradeConnection.upsert({
      where: { authorizationId: `pending-${userId}` },
      create: {
        userId,
        snapTradeUserId: snapUserId,
        snapTradeUserSecret: await encrypt(userSecret),
        authorizationId: `pending-${userId}`,
        brokerage: "",
        brokerageName: "",
        status: "pending",
      },
      update: {
        snapTradeUserId: snapUserId,
        snapTradeUserSecret: await encrypt(userSecret),
        brokerage: "",
        brokerageName: "",
        status: "pending",
      },
    });

    return { snapUserId, userSecret };
  }

  /**
   * For personal-key plans that have already registered a SnapTrade user:
   * validate the supplied credentials, persist them, then return a portal URL.
   */
  async getLoginPortalUrlForExistingUser(
    userId: string,
    snapTradeUserId: string,
    snapTradeUserSecret: string,
    options?: { broker?: string; reconnect?: string; customRedirect?: string },
  ): Promise<string> {
    const sdk = getSdk();

    // Attempt login first — this validates the credentials before we persist anything
    const res = await sdk.authentication.loginSnapTradeUser({
      userId: snapTradeUserId,
      userSecret: snapTradeUserSecret,
      broker: options?.broker,
      reconnect: options?.reconnect,
      connectionType: "trade",
      customRedirect: options?.customRedirect,
    } as Parameters<typeof sdk.authentication.loginSnapTradeUser>[0]);

    const redirectURI = (res.data as Record<string, unknown>).redirectURI as
      | string
      | undefined;
    if (!redirectURI) {
      throw new Error(
        `SnapTrade loginSnapTradeUser did not return a redirectURI. Response: ${JSON.stringify(res.data)}`,
      );
    }

    // Credentials are valid — upsert so they're used for all future calls
    await prisma.snapTradeConnection.upsert({
      where: { authorizationId: `pending-${userId}` },
      create: {
        userId,
        snapTradeUserId,
        snapTradeUserSecret: await encrypt(snapTradeUserSecret),
        authorizationId: `pending-${userId}`,
        brokerage: "",
        brokerageName: "",
        status: "pending",
      },
      update: {
        snapTradeUserId,
        snapTradeUserSecret: await encrypt(snapTradeUserSecret),
        brokerage: "",
        brokerageName: "",
        status: "pending",
      },
    });

    return redirectURI;
  }

  /**
   * Generate an OAuth portal URL for the user to connect their brokerage.
   * broker is optional (e.g. "WEALTHSIMPLE"); omit to show broker picker.
   */
  async getLoginPortalUrl(
    userId: string,
    options?: { broker?: string; reconnect?: string; customRedirect?: string },
  ): Promise<string> {
    const sdk = getSdk();
    const { snapUserId, userSecret } = await this.ensureUser(userId);

    const res = await sdk.authentication.loginSnapTradeUser({
      userId: snapUserId,
      userSecret,
      broker: options?.broker,
      reconnect: options?.reconnect,
      connectionType: "trade",
      customRedirect: options?.customRedirect,
    } as Parameters<typeof sdk.authentication.loginSnapTradeUser>[0]);

    const redirectURI = (res.data as Record<string, unknown>).redirectURI as
      | string
      | undefined;
    if (!redirectURI) {
      throw new Error(
        `SnapTrade loginSnapTradeUser did not return a redirectURI. Response: ${JSON.stringify(res.data)}`,
      );
    }
    return redirectURI;
  }

  // ── Connection sync ────────────────────────────────────

  /**
   * Fetch live SnapTrade authorizations and promote any pending DB records to active.
   * Call this after the OAuth portal redirect as a fallback when webhooks are unavailable.
   */
  async syncConnections(
    userId: string,
  ): Promise<{ id: string; brokerage: string; brokerageName: string }[]> {
    const { snapUserId, userSecret } = await this.ensureUser(userId);
    const sdk = getSdk();

    const res = await sdk.connections.listBrokerageAuthorizations({
      userId: snapUserId,
      userSecret,
    });

    const authorizations = (res.data ?? []) as Array<{
      id?: string;
      brokerage?: { slug?: string; name?: string };
    }>;

    for (const auth of authorizations) {
      if (!auth.id) continue;

      const existing = await prisma.snapTradeConnection.findFirst({
        where: { authorizationId: auth.id },
      });

      if (existing) {
        // Ensure status is active (may have been set to removed by stale webhook)
        if (existing.status !== "active") {
          await prisma.snapTradeConnection.update({
            where: { id: existing.id },
            data: {
              status: "active",
              brokerage: auth.brokerage?.slug ?? existing.brokerage,
              brokerageName: auth.brokerage?.name ?? existing.brokerageName,
            },
          });
        }
      } else {
        // Find the pending record for this user and promote it
        const pending = await prisma.snapTradeConnection.findFirst({
          where: { userId, status: "pending" },
          orderBy: { createdAt: "desc" },
        });

        if (pending) {
          await prisma.snapTradeConnection.update({
            where: { id: pending.id },
            data: {
              authorizationId: auth.id,
              brokerage: auth.brokerage?.slug ?? "",
              brokerageName: auth.brokerage?.name ?? "",
              status: "active",
            },
          });
        } else {
          // No pending record — create a fresh active connection
          await prisma.snapTradeConnection.create({
            data: {
              userId,
              snapTradeUserId: snapUserId,
              snapTradeUserSecret: await encrypt(userSecret),
              authorizationId: auth.id,
              brokerage: auth.brokerage?.slug ?? "",
              brokerageName: auth.brokerage?.name ?? "",
              status: "active",
            },
          });
        }
      }
    }

    const active = await prisma.snapTradeConnection.findMany({
      where: { userId, status: "active" },
      select: { id: true, brokerage: true, brokerageName: true },
    });
    return active;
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
    } as Parameters<typeof sdk.connections.removeBrokerageAuthorization>[0]);

    await prisma.snapTradeConnection.deleteMany({
      where: { userId, authorizationId },
    });
  }

  // ── Account sync ───────────────────────────────────────

  /**
   * Sync balances, positions, and equity snapshot for a LIVE account.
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
    const userSecret = await decrypt(connection.snapTradeUserSecret);
    const externalAcctId = account.externalAcctId;

    // 1. Balances
    const balancesRes = await sdk.accountInformation.getUserAccountBalance({
      userId: snapUserId,
      userSecret,
      accountId: externalAcctId,
    } as Parameters<typeof sdk.accountInformation.getUserAccountBalance>[0]);

    const balances = balancesRes.data as Array<{
      currency?: string;
      cash?: number;
    }>;
    const cashCurrency = balances.find(
      (b) => b.currency === "USD" || b.currency === "CAD",
    );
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
    } as Parameters<typeof sdk.accountInformation.getUserAccountPositions>[0]);

    const positions = positionsRes.data as Array<{
      symbol?: { symbol?: string };
      units?: number;
      average_purchase_price?: number;
      price?: number;
      market_value?: number;
      open_pnl?: number;
    }>;

    for (const pos of positions ?? []) {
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

    // 3. Update lastSyncedAt on the connection
    await prisma.snapTradeConnection.update({
      where: { id: connection.id },
      data: { lastSyncedAt: new Date() },
    });

    // 4. Equity snapshot
    const freshPositions = await prisma.position.findMany({
      where: { accountId: account.id },
    });
    const marketValue = freshPositions.reduce(
      (s, p) => s + Number(p.marketValue ?? p.averageCost) * Number(p.quantity),
      0,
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
   * Place a live order via SnapTrade using the two-step impact → commit flow.
   */
  async placeOrder(
    userId: string,
    account: { id: string; externalAcctId: string },
    input: LiveOrderInput,
  ): Promise<{ brokerage_order_id: string; status: string; provider_trade_id: string }> {
    const connection = await prisma.snapTradeConnection.findFirst({
      where: { userId },
    });
    if (!connection) throw new Error("No SnapTrade connection found");

    const sdk = getSdk();
    const snapUserId = connection.snapTradeUserId;
    const userSecret = await decrypt(connection.snapTradeUserSecret);

    const universalSymbolId = await this._resolveUniversalSymbolId(
      snapUserId,
      userSecret,
      input.symbol,
    );

    // 1. Impact check — validates the order and returns a short-lived trade_id
    const impactRes = await sdk.trading.getOrderImpact({
      userId: snapUserId,
      userSecret,
      account_id: account.externalAcctId,
      action: input.side,
      order_type: input.orderType,
      time_in_force: input.timeInForce,
      units: input.qty ?? undefined,
      price: input.limitPrice ?? undefined,
      stop: input.stopPrice ?? undefined,
      universal_symbol_id: universalSymbolId,
    } as Parameters<typeof sdk.trading.getOrderImpact>[0]);

    const impactData = impactRes.data as Record<string, unknown>;
    const trade = impactData?.trade as Record<string, unknown> | undefined;
    const tradeId = trade?.id as string | undefined;
    if (!tradeId)
      throw new Error("SnapTrade did not return a trade_id for impact check");

    // 2. Commit the order
    const commitRes = await sdk.trading.placeOrder({
      userId: snapUserId,
      userSecret,
      tradeId,
    } as Parameters<typeof sdk.trading.placeOrder>[0]);

    const commitData = commitRes.data as Record<string, unknown>;
    const brokerageOrder = commitData?.order as
      | Record<string, unknown>
      | undefined;
    if (!brokerageOrder)
      throw new Error("SnapTrade order commit returned no order object");

    return {
      brokerage_order_id: (brokerageOrder.brokerage_order_id as string) ?? "",
      status: (brokerageOrder.status as string) ?? "submitted",
      provider_trade_id: tradeId,
    };
  }

  /** Cancel a live order by its brokerage order ID. */
  async cancelOrder(
    userId: string,
    externalAcctId: string,
    brokerageOrderId: string,
  ) {
    const connection = await prisma.snapTradeConnection.findFirst({
      where: { userId },
    });
    if (!connection) throw new Error("No SnapTrade connection found");

    const sdk = getSdk();
    const snapUserId = connection.snapTradeUserId;
    const userSecret = await decrypt(connection.snapTradeUserSecret);

    await sdk.trading.cancelUserAccountOrder({
      userId: snapUserId,
      userSecret,
      accountId: externalAcctId,
      brokerage_order_id: brokerageOrderId,
    } as Parameters<typeof sdk.trading.cancelUserAccountOrder>[0]);
  }

  // ── Symbol resolution ──────────────────────────────────

  /** In-process cache: ticker → universalSymbolId. Stable across the process lifetime. */
  private _symbolCache = new Map<string, string>();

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
    } as Parameters<typeof sdk.referenceData.symbolSearchUserAccount>[0]);

    const results = res.data as Array<{ symbol?: string; id?: string }>;
    const match = results?.find((s) => s.symbol === symbol);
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
