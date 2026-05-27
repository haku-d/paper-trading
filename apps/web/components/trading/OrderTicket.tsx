"use client";

import * as React from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useTradingModeStore } from "@/store/trading-mode";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem } from "@/components/ui/select";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface OrderTicketProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultSymbol?: string;
  onOrderPlaced?: () => void;
}

type OrderSide = "BUY" | "SELL" | "SELL_SHORT" | "BUY_TO_COVER";
type OrderType = "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT";
type TimeInForce = "DAY" | "GTC" | "IOC" | "FOK";

const ORDER_TYPES: OrderType[] = ["MARKET", "LIMIT", "STOP", "STOP_LIMIT"];
const TIME_IN_FORCES: TimeInForce[] = ["DAY", "GTC", "IOC", "FOK"];

const SIDE_BUTTONS: { value: OrderSide; label: string }[] = [
  { value: "BUY", label: "BUY" },
  { value: "SELL", label: "SELL" },
];

// ─── Component ───────────────────────────────────────────────────────────────

export function OrderTicket({
  open,
  onOpenChange,
  defaultSymbol = "",
  onOrderPlaced,
}: OrderTicketProps) {
  const [symbol, setSymbol] = React.useState(defaultSymbol);
  const [side, setSide] = React.useState<OrderSide>("BUY");
  const [orderType, setOrderType] = React.useState<OrderType>("MARKET");
  const [timeInForce, setTimeInForce] = React.useState<TimeInForce>("DAY");
  const [qty, setQty] = React.useState("");
  const [limitPrice, setLimitPrice] = React.useState("");
  const [stopPrice, setStopPrice] = React.useState("");
  const [extendedHours, setExtendedHours] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [confirmLiveOpen, setConfirmLiveOpen] = React.useState(false);
  const mode = useTradingModeStore((s) => s.mode);

  // Reset the form every time the dialog opens
  React.useEffect(() => {
    if (open) {
      setSymbol(defaultSymbol ?? "");
      setSide("BUY");
      setOrderType("MARKET");
      setTimeInForce("DAY");
      setQty("");
      setLimitPrice("");
      setStopPrice("");
      setExtendedHours(false);
      setErrors({});
    }
  }, [open, defaultSymbol]);

  const showLimitPrice = orderType === "LIMIT" || orderType === "STOP_LIMIT";
  const showStopPrice = orderType === "STOP" || orderType === "STOP_LIMIT";

  // ─── Validation ────────────────────────────────────────────────────────────

  function validate(): Record<string, string> {
    const errs: Record<string, string> = {};

    if (!symbol.trim()) {
      errs.symbol = "Symbol is required";
    }
    const qtyNum = Number(qty);
    if (!qty.trim() || isNaN(qtyNum) || qtyNum <= 0) {
      errs.qty = "A positive quantity is required";
    }
    if (showLimitPrice) {
      const lp = Number(limitPrice);
      if (!limitPrice.trim() || isNaN(lp) || lp <= 0) {
        errs.limitPrice = "A positive limit price is required";
      }
    }
    if (showStopPrice) {
      const sp = Number(stopPrice);
      if (!stopPrice.trim() || isNaN(sp) || sp <= 0) {
        errs.stopPrice = "A positive stop price is required";
      }
    }
    return errs;
  }

  // ─── Submit ────────────────────────────────────────────────────────────

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    setErrors({});

    // Live mode: require a second confirmation before submitting
    if (mode === "live") {
      setConfirmLiveOpen(true);
      return;
    }

    await submitOrder();
  }

  async function submitOrder() {
    setLoading(true);

    try {
      const sym = symbol.trim().toUpperCase();
      const body: Record<string, unknown> = {
        symbol: sym,
        side,
        type: orderType,
        time_in_force: timeInForce,
        qty: Number(qty),
        extended_hours: extendedHours,
      };
      if (showLimitPrice) body.limit_price = Number(limitPrice);
      if (showStopPrice) body.stop_price = Number(stopPrice);

      const res = await fetch("/api/v1/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const json = await res.json();

      if (!res.ok) {
        // Extract a readable error message from the API response
        const msg =
          json?.error ??
          (Array.isArray(json?.details?.formErrors) &&
            json.details.formErrors[0]) ??
          "Failed to place order";
        toast.error(msg);
      } else {
        toast.success(
          `${side} ${qty} ${sym.trim().toUpperCase()} order placed successfully`,
        );
        onOrderPlaced?.();
        onOpenChange(false);
      }
    } catch {
      toast.error("Network error — please try again");
    } finally {
      setLoading(false);
    }
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {mode === "live" ? (
                <span className="flex items-center gap-2">
                  Place Order
                  <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-xs font-semibold text-orange-600 dark:text-orange-400">
                    LIVE
                  </span>
                </span>
              ) : (
                "Place Order"
              )}
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Symbol ─────────────────────────────────────────── */}
            <div className="space-y-1.5">
              <Label htmlFor="ot-symbol">Symbol</Label>
              <Input
                id="ot-symbol"
                placeholder="e.g. AAPL"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                autoComplete="off"
                aria-invalid={!!errors.symbol}
              />
              {errors.symbol && (
                <p className="text-xs text-destructive">{errors.symbol}</p>
              )}
            </div>

            {/* Side ───────────────────────────────────────────── */}
            <div className="space-y-1.5">
              <Label>Side</Label>
              <div className="grid grid-cols-2 gap-2">
                {SIDE_BUTTONS.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setSide(value)}
                    className={cn(
                      "rounded-md border px-3 py-2 text-sm font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      side === value &&
                        value === "BUY" &&
                        "bg-green-600 text-white border-green-600 shadow-sm",
                      side === value &&
                        value === "SELL" &&
                        "bg-red-600 text-white border-red-600 shadow-sm",
                      side !== value &&
                        "border-input bg-background hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Order Type + Time in Force ──────────────────────── */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ot-type">Order Type</Label>
                <Select
                  id="ot-type"
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as OrderType)}
                >
                  {ORDER_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t.replace(/_/g, " ")}
                    </SelectItem>
                  ))}
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ot-tif">Time in Force</Label>
                <Select
                  id="ot-tif"
                  value={timeInForce}
                  onChange={(e) =>
                    setTimeInForce(e.target.value as TimeInForce)
                  }
                >
                  {TIME_IN_FORCES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </Select>
              </div>
            </div>

            {/* Quantity ───────────────────────────────────────── */}
            <div className="space-y-1.5">
              <Label htmlFor="ot-qty">Quantity (Shares)</Label>
              <Input
                id="ot-qty"
                type="number"
                min="1"
                step="1"
                placeholder="100"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                aria-invalid={!!errors.qty}
              />
              {errors.qty && (
                <p className="text-xs text-destructive">{errors.qty}</p>
              )}
            </div>

            {/* Limit Price ─────────────────────────────────────── */}
            {showLimitPrice && (
              <div className="space-y-1.5">
                <Label htmlFor="ot-limit">Limit Price</Label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                    $
                  </span>
                  <Input
                    id="ot-limit"
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="0.00"
                    className="pl-7"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    aria-invalid={!!errors.limitPrice}
                  />
                </div>
                {errors.limitPrice && (
                  <p className="text-xs text-destructive">
                    {errors.limitPrice}
                  </p>
                )}
              </div>
            )}

            {/* Stop Price ──────────────────────────────────────── */}
            {showStopPrice && (
              <div className="space-y-1.5">
                <Label htmlFor="ot-stop">Stop Price</Label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                    $
                  </span>
                  <Input
                    id="ot-stop"
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="0.00"
                    className="pl-7"
                    value={stopPrice}
                    onChange={(e) => setStopPrice(e.target.value)}
                    aria-invalid={!!errors.stopPrice}
                  />
                </div>
                {errors.stopPrice && (
                  <p className="text-xs text-destructive">{errors.stopPrice}</p>
                )}
              </div>
            )}

            {/* Extended Hours ──────────────────────────────────── */}
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                id="ot-ext"
                type="checkbox"
                className="h-4 w-4 rounded border-input accent-primary"
                checked={extendedHours}
                onChange={(e) => setExtendedHours(e.target.checked)}
              />
              Extended hours trading
            </label>

            {/* Actions ────────────────────────────────────────────── */}
            <DialogFooter className="pt-2 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={loading}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={loading}
                className={cn(
                  side === "BUY"
                    ? "bg-green-600 hover:bg-green-700 focus-visible:ring-green-600 text-white"
                    : "bg-red-600 hover:bg-red-700 focus-visible:ring-red-600 text-white",
                )}
              >
                {loading ? "Placing…" : `Place ${side} Order`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Live order confirmation dialog */}
      <AlertDialog open={confirmLiveOpen} onOpenChange={setConfirmLiveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Live Order</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  You are placing a <strong>REAL order</strong> that will use
                  actual funds in your brokerage account.
                </p>
                <div className="rounded-md bg-muted px-3 py-2 text-sm font-mono">
                  {side} {qty} {symbol.trim().toUpperCase()}{" "}
                  {orderType === "MARKET"
                    ? "@ Market Price"
                    : orderType === "LIMIT"
                      ? `@ $${limitPrice} (Limit)`
                      : orderType === "STOP"
                        ? `@ $${stopPrice} (Stop)`
                        : `Stop $${stopPrice} / Limit $${limitPrice}`}
                </div>
                <p className="text-xs text-muted-foreground">
                  This action cannot be undone once submitted to the brokerage.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={loading}>Go Back</AlertDialogCancel>
            <AlertDialogAction
              disabled={loading}
              className="bg-orange-600 hover:bg-orange-700 focus-visible:ring-orange-600"
              onClick={() => {
                setConfirmLiveOpen(false);
                submitOrder();
              }}
            >
              {loading ? "Placing…" : "Place Live Order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
