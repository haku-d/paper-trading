"use client";

import * as React from "react";
import useSWR from "swr";
import { useRouter } from "next/navigation";
import { FlaskConical, Zap, ChevronsUpDown, Check, Plus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useTradingModeStore, type TradingMode } from "@/store/trading-mode";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

interface TradingAccount {
  id: string;
  mode: "SANDBOX" | "LIVE";
  name: string;
  currency: string;
  cashBalance: number;
}

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function toStoreMode(mode: "SANDBOX" | "LIVE"): TradingMode {
  return mode === "SANDBOX" ? "sandbox" : "live";
}

function ModeIcon({
  mode,
  className,
}: {
  mode: "SANDBOX" | "LIVE";
  className?: string;
}) {
  return mode === "SANDBOX" ? (
    <FlaskConical className={cn("shrink-0", className)} />
  ) : (
    <Zap className={cn("shrink-0", className)} />
  );
}

function ModeBadge({ mode }: { mode: "SANDBOX" | "LIVE" }) {
  return (
    <span
      className={cn(
        "rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none",
        mode === "SANDBOX"
          ? "bg-muted text-muted-foreground"
          : "bg-orange-500/15 text-orange-600 dark:text-orange-400",
      )}
    >
      {mode === "SANDBOX" ? "Sandbox" : "Live"}
    </span>
  );
}

const DEFAULT_BALANCE = 100_000;
const MODE_DEFAULTS: Record<"SANDBOX" | "LIVE", string> = {
  SANDBOX: "Paper Account",
  LIVE: "Live Account",
};

function CreateAccountDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (account: TradingAccount) => void;
}) {
  const [selectedMode, setSelectedMode] = React.useState<"SANDBOX" | "LIVE">(
    "SANDBOX",
  );
  const [name, setName] = React.useState(MODE_DEFAULTS["SANDBOX"]);
  const [balanceStr, setBalanceStr] = React.useState(
    DEFAULT_BALANCE.toLocaleString("en-US"),
  );
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Reset form when dialog opens
  React.useEffect(() => {
    if (open) {
      setSelectedMode("SANDBOX");
      setName(MODE_DEFAULTS["SANDBOX"]);
      setBalanceStr(DEFAULT_BALANCE.toLocaleString("en-US"));
      setError(null);
    }
  }, [open]);

  // Sync default name when mode changes
  function handleModeChange(mode: "SANDBOX" | "LIVE") {
    setSelectedMode(mode);
    setName(MODE_DEFAULTS[mode]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const rawBalance = Number(balanceStr.replace(/[^0-9.]/g, ""));
    if (
      selectedMode === "SANDBOX" &&
      (isNaN(rawBalance) || rawBalance < 1000)
    ) {
      setError("Initial balance must be at least $1,000.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          mode: selectedMode,
          ...(selectedMode === "SANDBOX" ? { initialBalance: rawBalance } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to create account.");
        return;
      }
      toast.success(`"${data.account.name}" created`);
      onCreated(data.account);
      onOpenChange(false);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Create account</DialogTitle>
          <DialogDescription>
            Add a new trading account to your workspace.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 py-1">
          {/* Mode selector */}
          <div className="space-y-1.5">
            <Label>Mode</Label>
            <div className="flex items-center rounded-lg border p-0.5 gap-0.5 bg-muted">
              {(["SANDBOX", "LIVE"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => handleModeChange(m)}
                  className={cn(
                    "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all",
                    selectedMode === m
                      ? m === "SANDBOX"
                        ? "bg-background text-foreground shadow-sm"
                        : "bg-orange-500 text-white shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <ModeIcon mode={m} className="size-3" />
                  {m === "SANDBOX" ? "Sandbox" : "Live"}
                </button>
              ))}
            </div>
          </div>

          {/* Account name */}
          <div className="space-y-1.5">
            <Label htmlFor="account-name">Account name</Label>
            <Input
              id="account-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My Account"
              maxLength={100}
              required
            />
          </div>

          {/* Initial balance — sandbox only */}
          {selectedMode === "SANDBOX" && (
            <div className="space-y-1.5">
              <Label htmlFor="initial-balance">Initial balance</Label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                  $
                </span>
                <Input
                  id="initial-balance"
                  className="pl-6"
                  value={balanceStr}
                  onChange={(e) => setBalanceStr(e.target.value)}
                  onBlur={() => {
                    const n = Number(balanceStr.replace(/[^0-9.]/g, ""));
                    if (!isNaN(n))
                      setBalanceStr(
                        n.toLocaleString("en-US", { maximumFractionDigits: 0 }),
                      );
                  }}
                  placeholder="100,000"
                  inputMode="numeric"
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Min $1,000 · Max $10,000,000
              </p>
            </div>
          )}

          {selectedMode === "LIVE" && (
            <p className="rounded-md border border-orange-200 bg-orange-50 px-3 py-2 text-[11px] text-orange-700 dark:border-orange-900 dark:bg-orange-950/30 dark:text-orange-400">
              Live account balance is synced from your connected brokerage.
            </p>
          )}

          {error && <p className="text-xs text-destructive">{error}</p>}

          <DialogFooter className="pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Creating…" : "Create account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AccountSwitcher() {
  const { activeAccountId, setAccount } = useTradingModeStore();
  const [createOpen, setCreateOpen] = React.useState(false);
  const router = useRouter();

  const { data, isLoading, mutate } = useSWR<{ accounts: TradingAccount[] }>(
    "/api/v1/accounts",
    fetcher,
    { revalidateOnFocus: false },
  );

  const accounts = data?.accounts ?? [];

  // On load: validate stored selection against fetched accounts and sync the
  // cookie so the server component can read the active account on next request.
  React.useEffect(() => {
    if (accounts.length === 0) return;
    const valid = accounts.find((a) => a.id === activeAccountId);
    const target = valid ?? accounts[0];
    setAccount(target.id, toStoreMode(target.mode));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts]);

  const activeAccount =
    accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  function handleCreated(account: TradingAccount) {
    mutate(
      (prev) => ({
        accounts: [...(prev?.accounts ?? []), account],
      }),
      { revalidate: false },
    );
    setAccount(account.id, toStoreMode(account.mode));
    router.refresh();
  }

  if (isLoading) {
    return <Skeleton className="h-8 w-36 rounded-md" />;
  }

  if (accounts.length === 0) {
    return null;
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-2 pl-2.5 pr-2 text-xs font-medium"
          >
            {activeAccount ? (
              <>
                <ModeIcon mode={activeAccount.mode} className="size-3.5" />
                <span className="max-w-28 truncate">{activeAccount.name}</span>
                <ModeBadge mode={activeAccount.mode} />
              </>
            ) : (
              <span className="text-muted-foreground">Select account</span>
            )}
            <ChevronsUpDown className="size-3 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">
            Trading account
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {accounts.map((account) => (
            <DropdownMenuItem
              key={account.id}
              onSelect={() => {
                setAccount(account.id, toStoreMode(account.mode));
                router.refresh();
              }}
              className="gap-2"
            >
              <ModeIcon
                mode={account.mode}
                className="size-3.5 text-muted-foreground"
              />
              <div className="flex flex-col gap-0.5 flex-1 min-w-0">
                <span className="truncate font-medium text-xs">
                  {account.name}
                </span>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {Number(account.cashBalance).toLocaleString("en-US", {
                    style: "currency",
                    currency: account.currency,
                    maximumFractionDigits: 0,
                  })}
                </span>
              </div>
              <ModeBadge mode={account.mode} />
              {account.id === activeAccountId && (
                <Check className="size-3.5 text-primary shrink-0" />
              )}
            </DropdownMenuItem>
          ))}

          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => setCreateOpen(true)}
            className="gap-2 text-muted-foreground"
          >
            <Plus className="size-3.5" />
            <span className="text-xs">New account</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <CreateAccountDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={handleCreated}
      />
    </>
  );
}
