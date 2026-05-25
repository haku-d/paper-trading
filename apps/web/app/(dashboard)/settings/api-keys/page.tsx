"use client";

import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Copy, FlaskConical, Plus, Trash2, Zap } from "lucide-react";

// ─── Types ────────────────────────────────────────────

interface AccountSummary {
  id: string;
  name: string;
  mode: "SANDBOX" | "LIVE";
}

interface ApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  account: AccountSummary | null;
}

// ─── Helpers ──────────────────────────────────────────

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function ModeBadge({ mode }: { mode: "SANDBOX" | "LIVE" }) {
  if (mode === "SANDBOX") {
    return (
      <Badge variant="secondary" className="gap-1 text-xs font-normal">
        <FlaskConical className="size-3" />
        Sandbox
      </Badge>
    );
  }
  return (
    <Badge
      variant="default"
      className="gap-1 text-xs font-normal bg-emerald-600 hover:bg-emerald-700"
    >
      <Zap className="size-3" />
      Live
    </Badge>
  );
}

// ─── Page ─────────────────────────────────────────────

export default function ApiKeysPage() {
  const [keys, setKeys] = React.useState<ApiKey[]>([]);
  const [keysLoading, setKeysLoading] = React.useState(true);
  const [accounts, setAccounts] = React.useState<AccountSummary[]>([]);
  const [accountsLoading, setAccountsLoading] = React.useState(true);

  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [nameInput, setNameInput] = React.useState("");
  const [selectedAccountId, setSelectedAccountId] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [plaintextKey, setPlaintextKey] = React.useState<string | null>(null);
  const [revokingId, setRevokingId] = React.useState<string | null>(null);

  // ── Fetch keys ────────────────────────────────────────

  async function fetchKeys() {
    try {
      const res = await fetch("/api/v1/api-keys");
      if (!res.ok) throw new Error("Failed to load API keys");
      const data = await res.json();
      setKeys(data.apiKeys);
    } catch {
      toast.error("Failed to load API keys");
    } finally {
      setKeysLoading(false);
    }
  }

  // ── Fetch accounts ────────────────────────────────────

  async function fetchAccounts() {
    try {
      const res = await fetch("/api/v1/accounts");
      if (!res.ok) throw new Error("Failed to load accounts");
      const data = await res.json();
      setAccounts(data.accounts ?? []);
    } catch {
      toast.error("Failed to load accounts");
    } finally {
      setAccountsLoading(false);
    }
  }

  React.useEffect(() => {
    fetchKeys();
    fetchAccounts();
  }, []);

  // ── Create key ────────────────────────────────────────

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!nameInput.trim() || !selectedAccountId) return;
    setCreating(true);
    try {
      const res = await fetch("/api/v1/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameInput.trim(),
          accountId: selectedAccountId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to create API key");
        return;
      }
      setPlaintextKey(data.plaintextKey);
      setKeys((prev) => [data.apiKey, ...prev]);
      setNameInput("");
      setSelectedAccountId("");
    } catch {
      toast.error("Failed to create API key");
    } finally {
      setCreating(false);
    }
  }

  // ── Revoke key ────────────────────────────────────────

  async function handleRevoke(id: string) {
    setRevokingId(id);
    try {
      const res = await fetch(`/api/v1/api-keys/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to revoke API key");
        return;
      }
      setKeys((prev) => prev.filter((k) => k.id !== id));
    } catch {
      toast.error("Failed to revoke API key");
    } finally {
      setRevokingId(null);
    }
  }

  // ── Dialog helpers ────────────────────────────────────

  function handleDialogOpenChange(open: boolean) {
    if (!open) {
      setPlaintextKey(null);
      setNameInput("");
      setSelectedAccountId("");
    }
    setDialogOpen(open);
  }

  async function handleCopyKey() {
    if (!plaintextKey) return;
    await navigator.clipboard.writeText(plaintextKey);
    toast.success("Key copied to clipboard");
  }

  // ── Render ────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">API Keys</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Generate keys for MCP / programmatic access. Each key is scoped to a
            specific trading account.
          </p>
        </div>
        <Button onClick={() => setDialogOpen(true)} className="shrink-0">
          <Plus className="size-4" />
          Create API Key
        </Button>
      </div>

      {/* Keys table */}
      <Card>
        <CardHeader>
          <CardTitle>Your Keys</CardTitle>
          <CardDescription>
            Active API keys. Each key can only access the account it was created
            for. Revoke keys you no longer need.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="rounded-b-lg border-t">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>Prefix</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Last Used</TableHead>
                  <TableHead className="w-15" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {keysLoading ? (
                  Array.from({ length: 3 }).map((_, i) => (
                    <TableRow key={i}>
                      <TableCell>
                        <Skeleton className="h-4 w-32" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-5 w-28 rounded-full" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-4 w-20" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-5 w-28 rounded-full" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-4 w-24" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-4 w-24" />
                      </TableCell>
                      <TableCell>
                        <Skeleton className="h-8 w-8" />
                      </TableCell>
                    </TableRow>
                  ))
                ) : keys.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="h-24 text-center text-muted-foreground text-sm"
                    >
                      No API keys yet. Create one to get started.
                    </TableCell>
                  </TableRow>
                ) : (
                  keys.map((key) => (
                    <TableRow key={key.id}>
                      <TableCell className="font-medium">{key.name}</TableCell>
                      <TableCell>
                        {key.account ? (
                          <div className="flex items-center gap-2">
                            <span className="text-sm">{key.account.name}</span>
                            <ModeBadge mode={key.account.mode} />
                          </div>
                        ) : (
                          <span className="text-sm text-muted-foreground">
                            —
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <code className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">
                          {key.keyPrefix}…
                        </code>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {key.scopes.map((scope) => (
                            <Badge
                              key={scope}
                              variant="secondary"
                              className="text-xs"
                            >
                              {scope}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {formatDate(key.createdAt)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {formatDate(key.lastUsedAt)}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-destructive hover:text-destructive hover:bg-destructive/10"
                          disabled={revokingId === key.id}
                          onClick={() => handleRevoke(key.id)}
                        >
                          <Trash2 className="size-4" />
                          <span className="sr-only">Revoke</span>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Create key dialog */}
      <Dialog open={dialogOpen} onOpenChange={handleDialogOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create API Key</DialogTitle>
          </DialogHeader>

          {plaintextKey ? (
            /* ── Show the generated key ── */
            <div className="space-y-4">
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
                <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                  This key will only be shown once. Copy it now.
                </p>
              </div>
              <div className="flex items-center gap-2 rounded-md border bg-muted px-3 py-2">
                <code className="flex-1 break-all font-mono text-xs text-foreground">
                  {plaintextKey}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  onClick={handleCopyKey}
                >
                  <Copy className="size-4" />
                  Copy
                </Button>
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button>I&apos;ve copied my key</Button>
                </DialogClose>
              </DialogFooter>
            </div>
          ) : (
            /* ── Create form ── */
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="key-name">Key Name</Label>
                <Input
                  id="key-name"
                  placeholder="e.g. My MCP Client"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  maxLength={64}
                  required
                  autoFocus
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="key-account">Trading Account</Label>
                {accountsLoading ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <Select
                    id="key-account"
                    value={selectedAccountId}
                    onChange={(e) => setSelectedAccountId(e.target.value)}
                    placeholder="Select an account…"
                    required
                  >
                    {accounts.map((acct) => (
                      <SelectItem key={acct.id} value={acct.id}>
                        {acct.name} (
                        {acct.mode === "SANDBOX" ? "Sandbox" : "Live"})
                      </SelectItem>
                    ))}
                  </Select>
                )}
                <p className="text-xs text-muted-foreground">
                  The key will only be able to access this account.
                </p>
              </div>

              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    Cancel
                  </Button>
                </DialogClose>
                <Button
                  type="submit"
                  disabled={creating || !nameInput.trim() || !selectedAccountId}
                >
                  {creating ? "Creating…" : "Create"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
