"use client";

import * as React from "react";
import useSWR from "swr";
import { Skeleton } from "@/components/ui/skeleton";
import { ConnectionCard } from "@/components/settings/ConnectionCard";
import { ConnectBrokerageButton } from "@/components/settings/ConnectBrokerageButton";
import { ConnectExistingSnapTradeDialog } from "@/components/settings/ConnectExistingSnapTradeDialog";
import { Zap } from "lucide-react";

interface LinkedAccount {
  id: string;
  name: string;
  cashBalance: number | string;
  mode: string;
  currency: string;
}

interface Connection {
  id: string;
  brokerage: string;
  brokerageName: string;
  status: string;
  lastSyncedAt: string | null;
  accounts: LinkedAccount[];
}

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function BrokeragePage() {
  const { data, isLoading, mutate } = useSWR<{ connections: Connection[] }>(
    "/api/v1/snaptrade/connections",
    fetcher,
    { revalidateOnFocus: true },
  );

  const connections = data?.connections ?? [];
  const connectionIds = connections.map((c) => c.id);

  function handleConnected() {
    // Mutate will re-fetch and show the new connection card
    mutate();
  }

  function handleDisconnected() {
    mutate();
  }

  return (
    <div className="max-w-2xl space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">
          Brokerage Connections
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Connect your brokerage account to enable live trading. Your orders
          will be executed in real time through SnapTrade.
        </p>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full rounded-lg" />
          <Skeleton className="h-32 w-full rounded-lg" />
        </div>
      ) : connections.length === 0 ? (
        /* Empty state */
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed py-16 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-orange-500/15 mb-4">
            <Zap className="size-6 text-orange-500" />
          </div>
          <h2 className="font-semibold text-lg mb-1">
            No brokerages connected
          </h2>
          <p className="text-sm text-muted-foreground max-w-xs mb-6">
            Connect your Wealthsimple (or any supported broker) account to start
            live trading from this app.
          </p>
          <ConnectBrokerageButton
            knownConnectionIds={connectionIds}
            onConnected={handleConnected}
          />
          <ConnectExistingSnapTradeDialog
            knownConnectionIds={connectionIds}
            onConnected={handleConnected}
          />
        </div>
      ) : (
        /* Existing connections */
        <div className="space-y-4">
          {connections.map((conn) => (
            <ConnectionCard
              key={conn.id}
              connection={conn}
              onDisconnected={handleDisconnected}
            />
          ))}

          <div className="pt-2 flex flex-wrap gap-2">
            <ConnectBrokerageButton
              knownConnectionIds={connectionIds}
              onConnected={handleConnected}
              className="w-full sm:w-auto"
            />
            <ConnectExistingSnapTradeDialog
              knownConnectionIds={connectionIds}
              onConnected={handleConnected}
              className="w-full sm:w-auto"
            />
          </div>
        </div>
      )}
    </div>
  );
}
