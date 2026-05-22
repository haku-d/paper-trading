"use client";

import * as React from "react";
import { mutate } from "swr";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { PlusCircle } from "lucide-react";
import { OrderTicket } from "./OrderTicket";
import { OrderBlotter } from "./OrderBlotter";
import { PositionsTable } from "./PositionsTable";

// ─── SWR keys used across child components ───────────────────────────────────
// Invalidating these triggers a fresh fetch in all mounted useSWR hooks
// that share the same key.

const SWR_KEYS = {
  openOrders: "/api/v1/orders?status=open",
  allOrders: "/api/v1/orders?limit=100",
  positions: "/api/v1/positions",
} as const;

// ─── OrdersPageClient ─────────────────────────────────────────────────────────

export function OrdersPageClient() {
  const [ticketOpen, setTicketOpen] = React.useState(false);
  const [ticketSymbol, setTicketSymbol] = React.useState<string | undefined>(
    undefined
  );

  /** Open the order ticket, optionally pre-filling a symbol */
  function openOrderTicket(symbol?: string) {
    setTicketSymbol(symbol);
    setTicketOpen(true);
  }

  /**
   * Called after a successful order placement or position close.
   * Revalidates all relevant SWR caches so every widget refreshes.
   */
  function handleOrderPlaced() {
    mutate(SWR_KEYS.openOrders);
    mutate(SWR_KEYS.allOrders);
    mutate(SWR_KEYS.positions);
  }

  return (
    <>
      {/* ── Order Ticket Modal ─────────────────────────────────────────── */}
      <OrderTicket
        open={ticketOpen}
        onOpenChange={setTicketOpen}
        defaultSymbol={ticketSymbol}
        onOrderPlaced={handleOrderPlaced}
      />

      {/* ── Page Body ─────────────────────────────────────────────────── */}
      <div className="space-y-6">
        {/* Page header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              Orders &amp; Positions
            </h1>
            <p className="text-muted-foreground text-sm mt-1">
              Manage your paper trading orders and monitor open positions.
            </p>
          </div>
          <Button onClick={() => openOrderTicket()} className="shrink-0">
            <PlusCircle className="size-4" />
            Place Order
          </Button>
        </div>

        <Separator />

        {/* Positions section */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold">
              Open Positions
            </CardTitle>
          </CardHeader>
          <CardContent>
            <PositionsTable onPositionClosed={handleOrderPlaced} />
          </CardContent>
        </Card>

        {/* Orders section */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base font-semibold">
              Order Blotter
            </CardTitle>
          </CardHeader>
          <CardContent>
            <OrderBlotter onPlaceOrder={openOrderTicket} />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
