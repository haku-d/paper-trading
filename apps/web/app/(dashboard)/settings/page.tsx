"use client";

import * as React from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Select, SelectItem } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { AccountTasksSettings } from "@/components/settings/account-tasks-settings";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TIMEZONES, CURRENCIES } from "@/lib/validations/auth";
import {
  AlertTriangle,
  ArrowLeft,
  Plus,
  RotateCcw,
  Save,
  KeyRound,
  FlaskConical,
  Zap,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import Link from "next/link";
import { DEFAULT_TRADING_PROFILE, type AutonomousEntryInterval, type TradingProfileSnapshot } from "@/lib/trading-engine/trading-profile";

// ─── Types ─────────────────────────────────────────────────────────────────

interface ProfileData {
  email: string;
  name: string;
  timezone: string;
  currency: string;
  autonomousPaperStartTime: string;
}

interface AccountSettings {
  id: string;
  mode: "SANDBOX" | "LIVE";
  name: string;
  currency: string;
  cashBalance: number;
  initialBalance: number;
  slippageBps: number;
}

interface TradingProfileResponse {
  profile: TradingProfileSnapshot;
  version: {
    id: string;
    number: number;
    status: "DRAFT" | "ACTIVE" | "ARCHIVED";
    createdAt: string;
    activatedAt: string | null;
  };
  account: {
    id: string;
    mode: "SANDBOX" | "LIVE";
  };
}

interface TradingProfileVersionRow {
  id: string;
  number: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  createdAt: string;
  activatedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
}

interface TradingProfileVersionsResponse {
  profile: { id: string; name: string } | null;
  versions: TradingProfileVersionRow[];
  account: { id: string; mode: "SANDBOX" | "LIVE" };
}

function formatProfileTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

// ─── Skeleton loader ────────────────────────────────────────────────────────

function FieldSkeleton() {
  return (
    <div className="space-y-2">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}

// ─── Profile Tab ────────────────────────────────────────────────────────────

function ProfileTab({
  loading,
  profile,
  setProfile,
}: {
  loading: boolean;
  profile: ProfileData;
  setProfile: React.Dispatch<React.SetStateAction<ProfileData>>;
}) {
  const { update: updateSession } = useSession();
  const [savingProfile, setSavingProfile] = React.useState(false);
  const [passwordForm, setPasswordForm] = React.useState({
    current: "",
    newPwd: "",
    confirm: "",
  });
  const [savingPassword, setSavingPassword] = React.useState(false);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await fetch("/api/v1/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: profile.name || null,
          timezone: profile.timezone,
          currency: profile.currency,
          autonomousPaperStartTime: profile.autonomousPaperStartTime,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to save profile");
        return;
      }
      // Refresh the session so the top-bar name updates
      await updateSession({ name: data.user.name });
      toast.success("Profile saved");
    } catch {
      toast.error("Failed to save profile");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (passwordForm.newPwd !== passwordForm.confirm) {
      toast.error("New passwords do not match");
      return;
    }
    if (passwordForm.newPwd.length < 8) {
      toast.error("New password must be at least 8 characters");
      return;
    }
    setSavingPassword(true);
    try {
      const res = await fetch("/api/v1/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: passwordForm.current,
          newPassword: passwordForm.newPwd,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to change password");
        return;
      }
      setPasswordForm({ current: "", newPwd: "", confirm: "" });
      toast.success("Password updated");
    } catch {
      toast.error("Failed to change password");
    } finally {
      setSavingPassword(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* ── Profile information ─────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>Profile Information</CardTitle>
          <CardDescription>
            Update your display name and regional preferences.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="grid gap-5 sm:grid-cols-2">
              <FieldSkeleton />
              <FieldSkeleton />
              <FieldSkeleton />
              <FieldSkeleton />
            </div>
          ) : (
            <form onSubmit={handleSaveProfile} className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-2">
                {/* Name */}
                <div className="space-y-2">
                  <Label htmlFor="name">
                    Display Name{" "}
                    <span className="text-muted-foreground">(optional)</span>
                  </Label>
                  <Input
                    id="name"
                    placeholder="Your name"
                    value={profile.name}
                    onChange={(e) =>
                      setProfile((p) => ({ ...p, name: e.target.value }))
                    }
                    maxLength={100}
                    disabled={savingProfile}
                  />
                </div>

                {/* Email (read-only) */}
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    value={profile.email}
                    disabled
                    className="bg-muted/50"
                  />
                  <p className="text-xs text-muted-foreground">
                    Email cannot be changed.
                  </p>
                </div>

                {/* Timezone */}
                <div className="space-y-2">
                  <Label htmlFor="timezone">Timezone</Label>
                  <Select
                    id="timezone"
                    value={profile.timezone}
                    onChange={(e) =>
                      setProfile((p) => ({ ...p, timezone: e.target.value }))
                    }
                    disabled={savingProfile}
                  >
                    {TIMEZONES.map((tz) => (
                      <SelectItem key={tz.value} value={tz.value}>
                        {tz.label}
                      </SelectItem>
                    ))}
                  </Select>
                </div>

                {/* Autonomous start time */}
                <div className="space-y-2">
                  <Label htmlFor="autonomous-paper-start-time">Autonomous Start Time</Label>
                  <Input
                    id="autonomous-paper-start-time"
                    type="time"
                    value={profile.autonomousPaperStartTime}
                    onChange={(e) =>
                      setProfile((p) => ({ ...p, autonomousPaperStartTime: e.target.value }))
                    }
                    disabled={savingProfile}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Used with your timezone to schedule autonomous paper trading on weekdays.
                  </p>
                </div>

                {/* Currency */}
                <div className="space-y-2">
                  <Label htmlFor="currency">Display Currency</Label>
                  <Select
                    id="currency"
                    value={profile.currency}
                    onChange={(e) =>
                      setProfile((p) => ({ ...p, currency: e.target.value }))
                    }
                    disabled={savingProfile}
                  >
                    {CURRENCIES.map((c) => (
                      <SelectItem key={c.value} value={c.value}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </Select>
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <Button type="submit" disabled={savingProfile}>
                  <Save className="size-4" />
                  {savingProfile ? "Saving…" : "Save Profile"}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* ── Change Password ─────────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>Change Password</CardTitle>
          <CardDescription>
            Leave blank if you signed in via OAuth and have no password set.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-5">
              <FieldSkeleton />
              <FieldSkeleton />
              <FieldSkeleton />
            </div>
          ) : (
            <form onSubmit={handleChangePassword} className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="current-password">Current Password</Label>
                  <Input
                    id="current-password"
                    type="password"
                    placeholder="••••••••"
                    value={passwordForm.current}
                    onChange={(e) =>
                      setPasswordForm((p) => ({
                        ...p,
                        current: e.target.value,
                      }))
                    }
                    required
                    disabled={savingPassword}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="new-password">New Password</Label>
                  <Input
                    id="new-password"
                    type="password"
                    placeholder="Min. 8 characters"
                    value={passwordForm.newPwd}
                    onChange={(e) =>
                      setPasswordForm((p) => ({
                        ...p,
                        newPwd: e.target.value,
                      }))
                    }
                    required
                    disabled={savingPassword}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirm-password">Confirm New Password</Label>
                  <Input
                    id="confirm-password"
                    type="password"
                    placeholder="••••••••"
                    value={passwordForm.confirm}
                    onChange={(e) =>
                      setPasswordForm((p) => ({
                        ...p,
                        confirm: e.target.value,
                      }))
                    }
                    required
                    disabled={savingPassword}
                  />
                </div>
              </div>
              <div className="flex justify-end pt-1">
                <Button
                  type="submit"
                  variant="outline"
                  disabled={
                    savingPassword ||
                    !passwordForm.current ||
                    !passwordForm.newPwd ||
                    !passwordForm.confirm
                  }
                >
                  <KeyRound className="size-4" />
                  {savingPassword ? "Updating…" : "Update Password"}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* ── API Keys shortcut ─────────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>API Keys</CardTitle>
          <CardDescription>
            Generate keys for MCP or programmatic access to your account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" asChild>
            <Link href="/settings/api-keys">Manage API Keys</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Sandbox Tab ────────────────────────────────────────────────────────────

// ─── Account Card (one per account) ───────────────────────────────────────

function AccountCard({
  account: initialAccount,
  isActive,
}: {
  account: AccountSettings;
  isActive: boolean;
}) {
  const [account, setAccount] = React.useState(initialAccount);
  const [form, setForm] = React.useState({
    name: initialAccount.name,
    currency: initialAccount.currency,
    initialBalance: String(initialAccount.initialBalance),
    slippageBps: String(initialAccount.slippageBps),
  });
  const [saving, setSaving] = React.useState(false);
  const [resetDialogOpen, setResetDialogOpen] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [confirmText, setConfirmText] = React.useState("");

  const isSandbox = account.mode === "SANDBOX";

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const slippageBps = Number(form.slippageBps);
    const initialBalance = Number(form.initialBalance);

    if (isSandbox) {
      if (
        !Number.isInteger(slippageBps) ||
        slippageBps < 0 ||
        slippageBps > 500
      ) {
        toast.error("Slippage must be an integer between 0 and 500 bps");
        return;
      }
      if (form.currency !== "USD" && form.currency !== "CAD") {
        toast.error("Account currency must be USD or CAD");
        return;
      }
      if (initialBalance < 1000 || initialBalance > 10_000_000) {
        toast.error("Initial balance must be between $1,000 and $10,000,000");
        return;
      }
    }
    if (!form.name.trim()) {
      toast.error("Account name cannot be empty");
      return;
    }

    setSaving(true);
    try {
      const body: Record<string, unknown> = { name: form.name.trim() };
      if (isSandbox) {
        body.currency = form.currency;
        body.slippageBps = slippageBps;
        body.initialBalance = initialBalance;
      }
      const res = await fetch(`/api/v1/accounts/${account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to save settings");
        return;
      }
      setAccount({
        ...account,
        ...data.account,
        cashBalance: Number(data.account.cashBalance),
        initialBalance: Number(data.account.initialBalance),
      });
      toast.success("Account settings saved");
    } catch {
      toast.error("Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    setResetting(true);
    try {
      const res = await fetch(`/api/v1/accounts/${account.id}/reset`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Reset failed");
        return;
      }
      setAccount((prev) => ({ ...prev, cashBalance: data.cashBalance }));
      setResetDialogOpen(false);
      setConfirmText("");
      toast.success(
        `Account reset — cash restored to $${data.cashBalance.toLocaleString()}`,
      );
    } catch {
      toast.error("Reset failed");
    } finally {
      setResetting(false);
    }
  }

  const fmtAccountCurrency = (v: number) =>
    v.toLocaleString("en-US", {
      style: "currency",
      currency: account.currency,
      minimumFractionDigits: 2,
    });

  const ModeIcon = isSandbox ? FlaskConical : Zap;

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ModeIcon className="size-4 text-muted-foreground shrink-0" />
            <CardTitle className="text-base">{account.name}</CardTitle>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                isSandbox
                  ? "bg-muted text-muted-foreground"
                  : "bg-orange-500/15 text-orange-600 dark:text-orange-400"
              }`}
            >
              {isSandbox ? "Sandbox" : "Live"}
            </span>
            {isActive && (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                Active
              </span>
            )}
          </div>
          <CardDescription>
            {isSandbox
              ? "Configure name, starting balance, and fill simulation."
              : "Configure name. Balance is synced from your connected brokerage."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSave} className="space-y-5">
            <div className="grid gap-5 sm:grid-cols-2">
              {/* Account name */}
              <div className="space-y-2">
                <Label htmlFor={`name-${account.id}`}>Account Name</Label>
                <Input
                  id={`name-${account.id}`}
                  placeholder="My Account"
                  value={form.name}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, name: e.target.value }))
                  }
                  maxLength={100}
                  disabled={saving}
                />
              </div>

              {/* Current cash balance (read-only) */}
              <div className="space-y-2">
                <Label>Current Cash Balance</Label>
                <Input
                  value={fmtAccountCurrency(account.cashBalance)}
                  disabled
                  className="bg-muted/50 font-mono"
                />
                <p className="text-xs text-muted-foreground">
                  {isSandbox
                    ? "Live balance — changes with trades."
                    : "Synced from your connected brokerage."}
                </p>
              </div>

              {/* Sandbox-only fields */}
              {isSandbox && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor={`currency-${account.id}`}>Account Currency</Label>
                    <Select
                      id={`currency-${account.id}`}
                      value={form.currency}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, currency: e.target.value }))
                      }
                      disabled={saving}
                    >
                      {CURRENCIES.filter((currency) => currency.value === "USD" || currency.value === "CAD").map((currency) => (
                        <SelectItem key={currency.value} value={currency.value}>
                          {currency.label}
                        </SelectItem>
                      ))}
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Used by autonomous paper trading risk and order checks.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor={`initial-balance-${account.id}`}>
                      Initial Balance ({form.currency})
                    </Label>
                    <Input
                      id={`initial-balance-${account.id}`}
                      type="number"
                      min={1000}
                      max={10_000_000}
                      step={1000}
                      placeholder="100000"
                      value={form.initialBalance}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          initialBalance: e.target.value,
                        }))
                      }
                      disabled={saving}
                    />
                    <p className="text-xs text-muted-foreground">
                      Cash amount restored when you reset this account.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor={`slippage-${account.id}`}>
                      Simulated Slippage (basis points)
                    </Label>
                    <Input
                      id={`slippage-${account.id}`}
                      type="number"
                      min={0}
                      max={500}
                      step={1}
                      placeholder="5"
                      value={form.slippageBps}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, slippageBps: e.target.value }))
                      }
                      disabled={saving}
                    />
                    <p className="text-xs text-muted-foreground">
                      Applied to market-order fills. 5 bps = 0.05%.
                    </p>
                  </div>
                </>
              )}
            </div>

            <div className="flex justify-end pt-1">
              <Button type="submit" disabled={saving}>
                <Save className="size-4" />
                {saving ? "Saving…" : "Save Settings"}
              </Button>
            </div>
          </form>

          {/* Sandbox-only danger zone */}
          {isSandbox && (
            <>
              <Separator className="my-6" />
              <div className="flex items-center gap-2 mb-1">
                <AlertTriangle className="size-4 text-destructive" />
                <p className="text-sm font-semibold text-destructive">
                  Danger Zone
                </p>
              </div>
              <p className="text-xs text-muted-foreground mb-4">
                Irreversible actions that affect this sandbox account.
              </p>
              <div className="flex items-center justify-between gap-4 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                <div>
                  <p className="text-sm font-medium">Reset Account</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Deletes all positions, orders, and transactions, then
                    restores cash to the configured initial balance.
                  </p>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setResetDialogOpen(true)}
                  type="button"
                >
                  <RotateCcw className="size-4" />
                  Reset
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Reset confirmation dialog */}
      <Dialog
        open={resetDialogOpen}
        onOpenChange={(open) => {
          if (!open) setConfirmText("");
          setResetDialogOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-4" />
              Reset &quot;{account.name}&quot;?
            </DialogTitle>
            <DialogDescription className="pt-1">
              This will permanently delete all positions, orders, fills, and
              transactions. Cash will be restored to{" "}
              <strong>
                {fmtAccountCurrency(Number(form.initialBalance) || account.initialBalance)}
              </strong>
              .{" "}
              <span className="font-semibold text-foreground">
                This cannot be undone.
              </span>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor={`confirm-reset-${account.id}`} className="text-sm">
              Type <span className="font-mono font-semibold">RESET</span> to
              confirm
            </Label>
            <Input
              id={`confirm-reset-${account.id}`}
              placeholder="RESET"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              disabled={resetting}
            />
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => {
                setResetDialogOpen(false);
                setConfirmText("");
              }}
              disabled={resetting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleReset}
              disabled={resetting || confirmText !== "RESET"}
            >
              <RotateCcw className="size-4" />
              {resetting ? "Resetting…" : "Yes, Reset Account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ─── Accounts Tab ───────────────────────────────────────────────────────────

function AccountsTab() {
  const [loading, setLoading] = React.useState(true);
  const [accounts, setAccounts] = React.useState<AccountSettings[]>([]);
  const activeAccountId = React.useSyncExternalStore(
    (cb) => {
      window.addEventListener("storage", cb);
      return () => window.removeEventListener("storage", cb);
    },
    () => {
      try {
        const raw = localStorage.getItem("trading-mode");
        return raw
          ? ((JSON.parse(raw) as { state?: { activeAccountId?: string } }).state
              ?.activeAccountId ?? null)
          : null;
      } catch {
        return null;
      }
    },
    () => null,
  );

  React.useEffect(() => {
    fetch("/api/v1/accounts")
      .then((r) => r.json())
      .then((data) => {
        if (data.accounts) setAccounts(data.accounts as AccountSettings[]);
      })
      .catch(() => toast.error("Failed to load accounts"))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        {[0, 1].map((i) => (
          <Card key={i}>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Skeleton className="size-4 rounded" />
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-4 w-14 rounded-full" />
              </div>
              <Skeleton className="h-4 w-64 mt-1" />
            </CardHeader>
            <CardContent>
              <div className="grid gap-5 sm:grid-cols-2">
                <FieldSkeleton />
                <FieldSkeleton />
                <FieldSkeleton />
                <FieldSkeleton />
                <FieldSkeleton />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No accounts found. Create one from the account switcher in the top bar.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {accounts.map((account) => (
        <AccountCard
          key={account.id}
          account={account}
          isActive={account.id === activeAccountId}
        />
      ))}
    </div>
  );
}

// ─── Trading Profile Tab ─────────────────────────────────────────────────────

function ProfileNumberField({
  id,
  label,
  value,
  suffix,
  helper,
  min = 0,
  max,
  step = 1,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  suffix?: string;
  helper?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border bg-card p-3">
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(Number(event.target.value))}
          className="h-9 font-mono"
        />
        {suffix && <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span>}
      </div>
      {helper && <p className="text-xs text-muted-foreground">{helper}</p>}
    </div>
  );
}

function SettingsGroup({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3" aria-labelledby={`trading-profile-${title.toLowerCase().replaceAll(" ", "-")}`}>
      <div>
        <h3 id={`trading-profile-${title.toLowerCase().replaceAll(" ", "-")}`} className="text-sm font-semibold">
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  );
}

function TradingProfileSkeleton() {
  return (
    <Card aria-busy="true" aria-label="Loading trading profile">
      <CardHeader>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-72" />
      </CardHeader>
      <CardContent className="space-y-6">
        {[0, 1, 2].map((group) => (
          <div key={group} className="space-y-3">
            <Skeleton className="h-4 w-32" />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((item) => (
                <Skeleton key={item} className="h-20 rounded-lg" />
              ))}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function TradingProfileVersionListSkeleton() {
  return (
    <Card aria-busy="true" aria-label="Loading trading profile versions">
      <CardHeader>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-72" />
      </CardHeader>
      <CardContent className="space-y-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-24 w-full" />
      </CardContent>
    </Card>
  );
}

function statusBadgeVariant(status: TradingProfileVersionRow["status"]): React.ComponentProps<typeof Badge>["variant"] {
  if (status === "ACTIVE") return "success";
  if (status === "DRAFT") return "warning";
  return "outline";
}

function TradingProfileVersionList({
  loading,
  data,
  onSelect,
  onCreate,
}: {
  loading: boolean;
  data: TradingProfileVersionsResponse | null;
  onSelect: (versionId: string) => void;
  onCreate: () => Promise<string | null>;
}) {
  const [creating, setCreating] = React.useState(false);

  if (loading) return <TradingProfileVersionListSkeleton />;

  const profileName = data?.profile?.name ?? "Trading Profile";
  const accountMode = data?.account.mode.toLowerCase() ?? "sandbox";
  const versions = data?.versions ?? [];

  async function handleCreate() {
    setCreating(true);
    try {
      await onCreate();
    } finally {
      setCreating(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="size-4 text-muted-foreground" />
              <CardTitle>Trading Profile Versions</CardTitle>
            </div>
            <CardDescription>
              Pick a version to view or edit its thresholds. Saving creates a new draft version; activating promotes it to the active profile used by future analysis.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">{profileName}</Badge>
            <Badge variant="outline">{accountMode} account</Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {versions.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed bg-muted/30 px-4 py-8 text-center">
            <p className="text-sm text-muted-foreground">
              No trading profile versions yet. Create a first draft to start configuring thresholds for this account.
            </p>
            <Button type="button" disabled={creating} onClick={handleCreate}>
              <Plus className="size-4" />
              {creating ? "Creating…" : "Create first draft"}
            </Button>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last updated</TableHead>
                <TableHead className="w-12 text-right"><span className="sr-only">Open</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {versions.map((version) => (
                <TableRow
                  key={version.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Open ${profileName} version ${version.number}`}
                  className="cursor-pointer"
                  onClick={() => onSelect(version.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelect(version.id);
                    }
                  }}
                >
                  <TableCell className="font-medium">{profileName}</TableCell>
                  <TableCell className="font-mono">v{version.number}</TableCell>
                  <TableCell>
                    <Badge variant={statusBadgeVariant(version.status)}>{version.status}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatProfileTimestamp(version.updatedAt)}</TableCell>
                  <TableCell className="text-right text-muted-foreground">›</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function TradingProfileForm({
  initialLoading,
  initialData,
  initialDraftProfile,
  initialDraftVersionId,
  selectedVersionId,
  onBack,
  onChanged,
}: {
  initialLoading: boolean;
  initialData: TradingProfileResponse | null;
  initialDraftProfile: TradingProfileSnapshot | null;
  initialDraftVersionId: string | null;
  selectedVersionId: string | null;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [loading, setLoading] = React.useState(initialLoading);
  const [saving, setSaving] = React.useState(false);
  const [activating, setActivating] = React.useState(false);
  const [data, setData] = React.useState<TradingProfileResponse | null>(initialData);
  const [draftProfile, setDraftProfile] = React.useState<TradingProfileSnapshot | null>(initialDraftProfile);
  const [draftVersionId, setDraftVersionId] = React.useState<string | null>(initialDraftVersionId);

  React.useEffect(() => {
    if (initialData) return;
    let cancelled = false;

    const url = selectedVersionId
      ? `/api/v1/engine/profile/versions/${encodeURIComponent(selectedVersionId)}`
      : "/api/v1/engine/profile";

    fetch(url)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load trading profile");
        if (!cancelled) {
          const next = body as TradingProfileResponse;
          setData(next);
          setDraftProfile(next.profile);
          // The form edits a draft it owns; when viewing a non-draft version, the user must
          // make a change before saving, which `updateDraft` will null `draftVersionId` on.
          setDraftVersionId(next.version.status === "DRAFT" ? next.version.id : null);
        }
      })
      .catch((error) => {
        if (!cancelled) toast.error(error instanceof Error ? error.message : "Failed to load trading profile");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialData, selectedVersionId]);

  function updateDraft(updater: (profile: TradingProfileSnapshot) => TradingProfileSnapshot) {
    setDraftProfile((current) => current ? updater(current) : current);
    setDraftVersionId(null);
  }

  async function handleSaveDraft() {
    if (!draftProfile) return;
    setSaving(true);
    try {
      const res = await fetch("/api/v1/engine/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile: draftProfile }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error ?? "Failed to save trading profile");
        return;
      }
      const next = body as TradingProfileResponse;
      setData(next);
      setDraftProfile(next.profile);
      setDraftVersionId(next.version.id);
      toast.success("Trading profile draft saved");
      onChanged();
    } catch {
      toast.error("Failed to save trading profile");
    } finally {
      setSaving(false);
    }
  }

  async function handleActivateDraft() {
    if (!data) return;
    // Activate whichever version the form is currently loaded against. The repository
    // promotes any version (DRAFT, ACTIVE, ARCHIVED) back to ACTIVE, so this also
    // covers rolling an archived version forward.
    const targetVersionId = data.version.id;
    const targetVersionStatus = data.version.status;
    if (targetVersionStatus === "ACTIVE") return;

    setActivating(true);
    try {
      const res = await fetch("/api/v1/engine/profile/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: targetVersionId }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error ?? "Failed to activate trading profile");
        return;
      }
      const next = body as TradingProfileResponse;
      setData(next);
      setDraftProfile(next.profile);
      setDraftVersionId(null);
      toast.success("Trading profile activated");
      onChanged();
    } catch {
      toast.error("Failed to activate trading profile");
    } finally {
      setActivating(false);
    }
  }

  if (loading) return <TradingProfileSkeleton />;

  if (!data || !draftProfile) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Trading Profile</CardTitle>
          <CardDescription>
            Trading profile settings could not be loaded. Try refreshing the page.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const account = data.account;
  const disabled = saving || activating;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="space-y-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 h-7 w-fit gap-1 px-2 text-muted-foreground"
              onClick={onBack}
            >
              <ArrowLeft className="size-4" />
              Back to versions
            </Button>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="size-4 text-muted-foreground" />
                  <CardTitle>Trading Profile</CardTitle>
                </div>
                <CardDescription>
                  Configure the thresholds used by shadow analysis and future automated paper trading.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Badge variant="secondary">{draftProfile.name}</Badge>
                <Badge variant="outline">v{data.version.number}</Badge>
                <Badge variant="outline">{account.mode.toLowerCase()} account</Badge>
                <Badge variant={data.version.status === "ACTIVE" ? "success" : "warning"}>{data.version.status}</Badge>
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
            <div className="flex gap-3">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1">
                <p className="text-sm font-medium">Versioned trading controls</p>
                <p className="text-xs text-muted-foreground">
                  Saving creates a draft version. Activate the draft to make future analysis use the new thresholds; historical decisions keep their original profile version.
                </p>
                <p className="text-xs font-mono text-muted-foreground">Active/draft version: {draftProfile.profileVersionId}</p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="trading-profile-name">Profile name</Label>
            <Input
              id="trading-profile-name"
              value={draftProfile.name}
              maxLength={100}
              disabled={disabled}
              onChange={(event) => updateDraft((profile) => ({ ...profile, name: event.target.value }))}
            />
          </div>

          <SettingsGroup title="Universe mandate" description="Controls which TSX symbols can enter the strategy universe.">
            <ProfileNumberField id="profile-min-price" label="Minimum price" value={draftProfile.mandate.minPriceCad} suffix="CAD" min={0.01} step={0.01} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, mandate: { ...profile.mandate, minPriceCad: value } }))} />
            <ProfileNumberField id="profile-max-price" label="Maximum price" value={draftProfile.mandate.maxPriceCad} suffix="CAD" min={0.01} step={0.01} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, mandate: { ...profile.mandate, maxPriceCad: value } }))} />
            <ProfileNumberField id="profile-min-adv" label="Minimum ADV" value={draftProfile.mandate.minAdv20Shares} suffix="shares" helper="Prior completed sessions" min={0} step={1000} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, mandate: { ...profile.mandate, minAdv20Shares: value } }))} />
            <ProfileNumberField id="profile-dollar-volume" label="Median dollar volume" value={draftProfile.mandate.minMedianDollarVolumeCad} suffix="CAD" min={0} step={100000} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, mandate: { ...profile.mandate, minMedianDollarVolumeCad: value } }))} />
            <ProfileNumberField id="profile-daily-bars" label="Daily bars required" value={draftProfile.mandate.requiredDailyBars} min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, mandate: { ...profile.mandate, requiredDailyBars: value } }))} />
          </SettingsGroup>

          <SettingsGroup title="Data quality" description="Freshness and consistency checks before scanner decisions are trusted.">
            <ProfileNumberField id="profile-quote-age" label="Quote freshness" value={draftProfile.dataQuality.maxQuoteAgeMs / 1000} suffix="seconds" min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, dataQuality: { ...profile.dataQuality, maxQuoteAgeMs: value * 1000 } }))} />
            <ProfileNumberField id="profile-bar-stale" label="Bar stale multiplier" value={draftProfile.dataQuality.barStaleMultiplier} suffix="× interval" min={1} step={0.5} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, dataQuality: { ...profile.dataQuality, barStaleMultiplier: value } }))} />
            <ProfileNumberField id="profile-divergence" label="Quote/close divergence" value={draftProfile.dataQuality.maxQuoteLatestCloseDivergencePct} suffix="%" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, dataQuality: { ...profile.dataQuality, maxQuoteLatestCloseDivergencePct: value } }))} />
            <div className="space-y-2 rounded-lg border bg-card p-3">
              <div className="flex items-start gap-3">
                <input
                  id="profile-allow-missing-spread-sandbox"
                  type="checkbox"
                  checked={draftProfile.dataQuality.allowMissingSpreadInSandbox}
                  disabled={disabled}
                  onChange={(event) => updateDraft((profile) => ({ ...profile, dataQuality: { ...profile.dataQuality, allowMissingSpreadInSandbox: event.target.checked } }))}
                  className="mt-0.5 size-4 rounded border-input accent-primary"
                />
                <div className="space-y-1">
                  <Label htmlFor="profile-allow-missing-spread-sandbox" className="text-xs font-medium">Allow missing spread in sandbox</Label>
                  <p className="text-xs text-muted-foreground">Never bypasses spread validation for live accounts.</p>
                </div>
              </div>
            </div>
          </SettingsGroup>

          <SettingsGroup title="Scanner thresholds" description="Signals must satisfy these profile-sourced scanner rules.">
            <ProfileNumberField id="profile-momentum-rvol" label="Momentum RVOL" value={draftProfile.scanners.momentum.minRvol} min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, momentum: { ...profile.scanners.momentum, minRvol: value } } }))} />
            <ProfileNumberField id="profile-daily-change" label="Session change" value={draftProfile.scanners.momentum.minDailyChangePct} suffix="%" min={-100} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, momentum: { ...profile.scanners.momentum, minDailyChangePct: value } } }))} />
            <ProfileNumberField id="profile-quote-volume" label="Quote volume recheck" value={draftProfile.scanners.momentum.minQuoteVolumeShares} suffix="shares" min={0} step={1000} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, momentum: { ...profile.scanners.momentum, minQuoteVolumeShares: value } } }))} />
            <ProfileNumberField id="profile-resistance-atr-tolerance" label="Resistance tolerance" value={draftProfile.scanners.breakoutCandidate.resistanceAtrTolerance} suffix="ATR" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, breakoutCandidate: { ...profile.scanners.breakoutCandidate, resistanceAtrTolerance: value } } }))} />
            <ProfileNumberField id="profile-breakout-headroom" label="Breakout headroom" value={draftProfile.scanners.breakoutCandidate.minHeadroomPct} suffix="%" min={0} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, breakoutCandidate: { ...profile.scanners.breakoutCandidate, minHeadroomPct: value } } }))} />
            <ProfileNumberField id="profile-breakout-rvol" label="Breakout RVOL" value={draftProfile.scanners.breakoutCandidate.minRvol} min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, breakoutCandidate: { ...profile.scanners.breakoutCandidate, minRvol: value } } }))} />
            <ProfileNumberField id="profile-breakout-atr" label="Max ATR / close" value={draftProfile.scanners.breakoutCandidate.maxAtrClosePct} suffix="%" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, scanners: { ...profile.scanners, breakoutCandidate: { ...profile.scanners.breakoutCandidate, maxAtrClosePct: value } } }))} />
          </SettingsGroup>

          <SettingsGroup title="Setup thresholds" description="Controls when each supported technical setup becomes actionable.">
            <ProfileNumberField id="profile-breakout-close-location" label="Breakout close location" value={draftProfile.setups.breakout.minCloseLocation} suffix="0–1" min={0.01} max={1} step={0.05} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, setups: { ...profile.setups, breakout: { ...profile.setups.breakout, minCloseLocation: value } } }))} />
            <ProfileNumberField id="profile-retest-atr-tolerance" label="Breakout retest tolerance" value={draftProfile.setups.breakoutRetest.retestAtrTolerance} suffix="ATR" min={0.01} step={0.05} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, setups: { ...profile.setups, breakoutRetest: { ...profile.setups.breakoutRetest, retestAtrTolerance: value } } }))} />
            <ProfileNumberField id="profile-pullback-ema-tolerance" label="Pullback EMA tolerance" value={draftProfile.setups.pullbackInTrend.emaAtrTolerance} suffix="ATR" min={0.01} step={0.05} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, setups: { ...profile.setups, pullbackInTrend: { ...profile.setups.pullbackInTrend, emaAtrTolerance: value } } }))} />
            <ProfileNumberField id="profile-compression-range" label="Maximum compression" value={draftProfile.setups.rangeBreakCompression.maxCompressionPct} suffix="%" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, setups: { ...profile.setups, rangeBreakCompression: { ...profile.setups.rangeBreakCompression, maxCompressionPct: value } } }))} />
          </SettingsGroup>

          <SettingsGroup title="Quality gate" description="Hard limits that a high score cannot override.">
            <ProfileNumberField id="profile-min-score" label="Passing score" value={draftProfile.quality.minScore} suffix="/100" min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minScore: value } }))} />
            <ProfileNumberField id="profile-max-spread" label="Max spread" value={draftProfile.quality.maxCurrentSpreadBps} suffix="bps" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, maxCurrentSpreadBps: value } }))} />
            <ProfileNumberField id="profile-min-rr" label="Minimum reward/risk" value={draftProfile.quality.minRewardRisk} suffix="R" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minRewardRisk: value } }))} />
            <ProfileNumberField id="profile-min-stop-bps" label="Minimum stop floor" value={draftProfile.quality.minStopBps} suffix="bps" helper="Floor on stop distance as basis points of the entry price. 20 bps = 0.20%." min={1} step={5} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minStopBps: value } }))} />
            <ProfileNumberField id="profile-min-reward-bps" label="Minimum reward floor" value={draftProfile.quality.minRewardBps} suffix="bps" helper="Floor on reward distance as basis points of the entry price. 20 bps = 0.20%." min={1} step={5} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minRewardBps: value } }))} />
            <ProfileNumberField id="profile-min-stop" label="Minimum stop distance" value={draftProfile.quality.minStopAtrMultiple} suffix="ATR" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minStopAtrMultiple: value } }))} />
            <ProfileNumberField id="profile-max-stop" label="Maximum stop distance" value={draftProfile.quality.maxStopAtrMultiple} suffix="ATR" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, maxStopAtrMultiple: value } }))} />
            <ProfileNumberField id="profile-entry-chase" label="Max entry chase" value={draftProfile.quality.maxEntryChaseAtr} suffix="ATR" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, maxEntryChaseAtr: value } }))} />
            <ProfileNumberField id="profile-resistance-rr" label="Minimum resistance reward/risk" value={draftProfile.quality.minResistanceRewardRisk} suffix="R" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minResistanceRewardRisk: value } }))} />
            <ProfileNumberField id="profile-bar-liquidity" label="Minimum bar liquidity" value={draftProfile.quality.minBarVolumeSma} suffix="shares" min={0} step={1000} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, minBarVolumeSma: value } }))} />
            <ProfileNumberField id="profile-quality-max-atr" label="Maximum ATR / close" value={draftProfile.quality.maxAtrClosePct} suffix="%" min={0.1} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, maxAtrClosePct: value } }))} />
            <div className="space-y-2 rounded-lg border bg-card p-3 sm:col-span-2 lg:col-span-3">
              <div className="flex items-start gap-3">
                <input
                  id="profile-early-entry-enabled"
                  type="checkbox"
                  checked={draftProfile.quality.earlyEntry?.enabled ?? false}
                  disabled={disabled}
                  onChange={(event) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, earlyEntry: { ...(profile.quality.earlyEntry ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!), enabled: event.target.checked } } }))}
                  className="mt-0.5 size-4 rounded border-input accent-primary"
                />
                <div className="space-y-1">
                  <Label htmlFor="profile-early-entry-enabled" className="text-xs font-medium">Enable early-entry override</Label>
                  <p className="text-xs text-muted-foreground">Allow selected triggered setups to enter when they narrowly miss the normal passing score, using reduced risk sizing.</p>
                </div>
              </div>
            </div>
            <ProfileNumberField id="profile-early-entry-shortfall" label="Max score shortfall" value={draftProfile.quality.earlyEntry?.maxScoreShortfall ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!.maxScoreShortfall} suffix="points" helper="How far below the passing score an early-entry candidate may be." min={0} max={20} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, earlyEntry: { ...(profile.quality.earlyEntry ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!), maxScoreShortfall: value } } }))} />
            <ProfileNumberField id="profile-early-entry-risk" label="Early-entry risk" value={draftProfile.quality.earlyEntry?.riskMultiplier ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!.riskMultiplier} suffix="× normal" helper="0.5 means half the normal risk per trade." min={0.01} max={1} step={0.05} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, earlyEntry: { ...(profile.quality.earlyEntry ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!), riskMultiplier: value } } }))} />
            <div className="space-y-2 rounded-lg border bg-card p-3 sm:col-span-2 lg:col-span-3">
              <p className="text-xs font-medium text-muted-foreground">Early-entry setup whitelist</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {([
                  ["vwap_reclaim", "VWAP reclaim"],
                  ["pullback_in_trend", "Trend pullback"],
                  ["range_break_compression", "Range break"],
                  ["breakout", "Breakout"],
                  ["breakout_retest", "Breakout retest"],
                ] as const).map(([setup, label]) => (
                  <label key={setup} className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={(draftProfile.quality.earlyEntry?.allowedSetups ?? []).includes(setup)}
                      disabled={disabled}
                      onChange={(event) => updateDraft((profile) => {
                        const current = profile.quality.earlyEntry ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!;
                        const allowedSetups = event.target.checked
                          ? Array.from(new Set([...current.allowedSetups, setup]))
                          : current.allowedSetups.filter((candidate) => candidate !== setup);
                        return { ...profile, quality: { ...profile.quality, earlyEntry: { ...current, allowedSetups } } };
                      })}
                      className="mt-0.5 size-4 rounded border-input accent-primary"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <label className="flex items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={draftProfile.quality.earlyEntry?.requireAnyScannerPassed ?? true}
                  disabled={disabled}
                  onChange={(event) => updateDraft((profile) => ({ ...profile, quality: { ...profile.quality, earlyEntry: { ...(profile.quality.earlyEntry ?? DEFAULT_TRADING_PROFILE.quality.earlyEntry!), requireAnyScannerPassed: event.target.checked } } }))}
                  className="mt-0.5 size-4 rounded border-input accent-primary"
                />
                <span><span className="font-medium">Require scanner pass</span><br /><span className="text-muted-foreground">When off, a whitelisted setup can qualify without a passing scanner if other early-entry checks pass.</span></span>
              </label>
            </div>
          </SettingsGroup>

          <SettingsGroup title="Risk controls" description="Portfolio and execution limits applied before an autonomous paper order can be created.">
            <ProfileNumberField id="profile-risk-per-trade" label="Risk per trade" value={draftProfile.risk.riskPerTradePct} suffix="%" min={0.01} step={0.05} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, riskPerTradePct: value } }))} />
            <ProfileNumberField id="profile-max-open-risk" label="Maximum open risk" value={draftProfile.risk.maxOpenRiskPct} suffix="%" min={0.01} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxOpenRiskPct: value } }))} />
            <ProfileNumberField id="profile-max-daily-loss" label="Maximum daily loss" value={draftProfile.risk.maxDailyLossPct} suffix="%" min={0.01} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxDailyLossPct: value } }))} />
            <ProfileNumberField id="profile-max-drawdown" label="Maximum drawdown" value={draftProfile.risk.maxDrawdownPct} suffix="%" min={0.01} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxDrawdownPct: value } }))} />
            <ProfileNumberField id="profile-max-positions" label="Maximum positions" value={draftProfile.risk.maxPositions} min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxPositions: value } }))} />
            <ProfileNumberField id="profile-symbol-exposure" label="Maximum symbol exposure" value={draftProfile.risk.maxSymbolExposurePct} suffix="%" min={0.01} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxSymbolExposurePct: value } }))} />
            <ProfileNumberField id="profile-gross-exposure" label="Maximum gross exposure" value={draftProfile.risk.maxGrossExposurePct} suffix="%" min={0.01} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxGrossExposurePct: value } }))} />
            <ProfileNumberField id="profile-liquidity-participation" label="Maximum liquidity participation" value={draftProfile.risk.maxLiquidityParticipationPct} suffix="%" min={0.01} step={0.1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxLiquidityParticipationPct: value } }))} />
            <ProfileNumberField id="profile-sector-exposure" label="Maximum sector exposure" value={draftProfile.risk.maxSectorExposurePct ?? 50} suffix="%" min={0.01} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxSectorExposurePct: value } }))} />
            <ProfileNumberField id="profile-entry-gap" label="Maximum entry gap" value={draftProfile.risk.maxEntryGapBps ?? 75} suffix="bps" min={0.01} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxEntryGapBps: value } }))} />
            <ProfileNumberField id="profile-slippage" label="Maximum slippage" value={draftProfile.risk.maxSlippageBps ?? 50} suffix="bps" min={0.01} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, risk: { ...profile.risk, maxSlippageBps: value } }))} />
          </SettingsGroup>

          <SettingsGroup title="Entry session" description="Entry opens/closes define the Toronto window when new entries are considered; close cutoff also drives the forced-exit time used by trade plans and the day-replay engine.">
            <ProfileNumberField id="profile-entry-start" label="Entry opens" value={draftProfile.session.entryStartMinutes} suffix="minutes after midnight" min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, session: { ...profile.session, entryStartMinutes: value } }))} />
            <ProfileNumberField id="profile-entry-end" label="Entry closes" value={draftProfile.session.entryEndMinutes} suffix="minutes after midnight" min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, session: { ...profile.session, entryEndMinutes: value } }))} />
            <ProfileNumberField id="profile-close-cutoff" label="Close cutoff" value={draftProfile.session.closeCutoffMinutes ?? 30} suffix="minutes before market close" min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, session: { ...profile.session, closeCutoffMinutes: value } }))} />
          </SettingsGroup>

          <SettingsGroup title="Autonomous entries" description="Controls the chart interval used by autonomous entry detection and chart-signal replay.">
            <div className="space-y-2 rounded-lg border bg-card p-3">
              <Label htmlFor="profile-autonomous-entry-interval" className="text-xs font-medium text-muted-foreground">
                Entry chart interval
              </Label>
              <Select
                id="profile-autonomous-entry-interval"
                value={draftProfile.autonomous?.entryInterval ?? DEFAULT_TRADING_PROFILE.autonomous.entryInterval}
                disabled={disabled}
                onChange={(event) => updateDraft((profile) => ({
                  ...profile,
                  autonomous: {
                    ...(profile.autonomous ?? DEFAULT_TRADING_PROFILE.autonomous),
                    entryInterval: event.target.value as AutonomousEntryInterval,
                  },
                }))}
              >
                <SelectItem value="2m">2 minutes — faster, noisier signals</SelectItem>
                <SelectItem value="5m">5 minutes — slower, cleaner signals</SelectItem>
              </Select>
              <p className="text-xs text-muted-foreground">
                Live autonomous scans and chart-signal replay both use this interval.
              </p>
            </div>
          </SettingsGroup>

          <SettingsGroup title="Observation window" description="Maximum hold time before an open trade is force-closed. The continuation gate below is an opt-in overlay.">
            <ProfileNumberField id="profile-window-bars" label="Window size" value={draftProfile.observation.windowBars} suffix="bars" helper="Bars after the entry bar close before the engine force-closes the position." min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, windowBars: value } }))} />
            <ProfileNumberField id="profile-bar-interval" label="Bar interval" value={draftProfile.observation.barIntervalMinutes} suffix="minutes" min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, barIntervalMinutes: value } }))} />
          </SettingsGroup>

          <SettingsGroup title="Profit protection" description="Optional exit overlay that closes extended winners after they retrace from maximum favorable excursion.">
            <div className="space-y-2 rounded-lg border bg-card p-3 sm:col-span-2 lg:col-span-3">
              <div className="flex items-start gap-3">
                <input
                  id="profile-profit-protection-enabled"
                  type="checkbox"
                  checked={draftProfile.observation.profitProtection?.enabled ?? false}
                  disabled={disabled}
                  onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, profitProtection: { ...(profile.observation.profitProtection ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!), enabled: event.target.checked } } }))}
                  className="mt-0.5 size-4 rounded border-input accent-primary"
                />
                <div className="space-y-1">
                  <Label htmlFor="profile-profit-protection-enabled" className="text-xs font-medium">Enable profit protection</Label>
                  <p className="text-xs text-muted-foreground">When on, the engine exits profitable extended trades once current unrealized P&amp;L gives back too much from MFE.</p>
                </div>
              </div>
            </div>
            <ProfileNumberField id="profile-profit-min-mfe" label="Minimum MFE" value={draftProfile.observation.profitProtection?.minMfeBps ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!.minMfeBps} suffix="bps" helper="Profit protection activates only after this favorable excursion. 50 bps = 0.50%." min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, profitProtection: { ...(profile.observation.profitProtection ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!), minMfeBps: value } } }))} />
            <ProfileNumberField id="profile-profit-retracement" label="Max MFE retracement" value={draftProfile.observation.profitProtection?.maxRetracementPct ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!.maxRetracementPct} suffix="%" helper="Exit when unrealized P&L gives back this percent of best open profit." min={1} max={100} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, profitProtection: { ...(profile.observation.profitProtection ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!), maxRetracementPct: value } } }))} />
            <ProfileNumberField id="profile-profit-min-extensions" label="Min gate extensions" value={draftProfile.observation.profitProtection?.minContinuationExtensions ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!.minContinuationExtensions ?? 1} suffix="extensions" helper="Wait for this many continuation extensions before profit protection can close the trade." min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, profitProtection: { ...(profile.observation.profitProtection ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!), minContinuationExtensions: value } } }))} />
            <div className="space-y-2 rounded-lg border bg-card p-3">
              <label className="flex items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={draftProfile.observation.profitProtection?.requireContinuationExtension ?? true}
                  disabled={disabled}
                  onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, profitProtection: { ...(profile.observation.profitProtection ?? DEFAULT_TRADING_PROFILE.observation.profitProtection!), requireContinuationExtension: event.target.checked } } }))}
                  className="mt-0.5 size-4 rounded border-input accent-primary"
                />
                <span><span className="font-medium">Require continuation extension</span><br /><span className="text-muted-foreground">Only protect trades that the continuation gate has already extended.</span></span>
              </label>
            </div>
          </SettingsGroup>

          <SettingsGroup title="Continuation gate" description="Opt-in overlay that extends the observation window when momentum is continuing. Default: off. Run the replay evaluator before flipping on.">
            <div className="space-y-2 rounded-lg border bg-card p-3 sm:col-span-2 lg:col-span-3">
              <div className="flex items-start gap-3">
                <input
                  id="profile-gate-enabled"
                  type="checkbox"
                  checked={draftProfile.observation.continuationGate.enabled}
                  disabled={disabled}
                  onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, enabled: event.target.checked } } }))}
                  className="mt-0.5 size-4 rounded border-input accent-primary"
                />
                <div className="space-y-1">
                  <Label htmlFor="profile-gate-enabled" className="text-xs font-medium">Enable continuation gate</Label>
                  <p className="text-xs text-muted-foreground">When off, the engine force-closes past-deadline trades immediately with exit reason "window_expired". See the runbook for the replay evaluator.</p>
                </div>
              </div>
            </div>
            <ProfileNumberField id="profile-gate-max-extensions" label="Max deadline extensions" value={draftProfile.observation.continuationGate.maxExtensions} suffix="extensions" helper="0 disables re-arming; 1 is the recommended cap." min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, maxExtensions: value } } }))} />
            <ProfileNumberField id="profile-gate-ema-period" label="EMA period" value={draftProfile.observation.continuationGate.emaPeriod} suffix="bars" helper="Period for the priceAboveEma20 clause. 20 bars on 5-min bars ≈ 100 minutes of context." min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, emaPeriod: value } } }))} />
            <ProfileNumberField id="profile-gate-prior-window" label="Prior window" value={draftProfile.observation.continuationGate.priorWindowBars} suffix="bars" helper="Lookback for the noLowerLow and healthyVolume clauses." min={1} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, priorWindowBars: value } } }))} />
            <ProfileNumberField id="profile-gate-profit-threshold" label="Profit threshold" value={draftProfile.observation.continuationGate.clauses.profitThresholdBps} suffix="bps" helper="Minimum gain above entry fill to justify holding. 10 bps ≈ 0.10%." min={0} step={1} disabled={disabled} onChange={(value) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, clauses: { ...profile.observation.continuationGate.clauses, profitThresholdBps: value } } } }))} />
            <div className="space-y-2 rounded-lg border bg-card p-3 sm:col-span-2 lg:col-span-3">
              <p className="text-xs font-medium text-muted-foreground">Required clauses (all five must pass to HOLD)</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draftProfile.observation.continuationGate.clauses.priceAboveVwap}
                    disabled={disabled}
                    onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, clauses: { ...profile.observation.continuationGate.clauses, priceAboveVwap: event.target.checked } } } }))}
                    className="mt-0.5 size-4 rounded border-input accent-primary"
                  />
                  <span><span className="font-medium">Above VWAP</span><br /><span className="text-muted-foreground">last close &gt; VWAP since entry</span></span>
                </label>
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draftProfile.observation.continuationGate.clauses.priceAboveEma20}
                    disabled={disabled}
                    onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, clauses: { ...profile.observation.continuationGate.clauses, priceAboveEma20: event.target.checked } } } }))}
                    className="mt-0.5 size-4 rounded border-input accent-primary"
                  />
                  <span><span className="font-medium">Above EMA</span><br /><span className="text-muted-foreground">last close &gt; EMA(closes)</span></span>
                </label>
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draftProfile.observation.continuationGate.clauses.noLowerLow}
                    disabled={disabled}
                    onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, clauses: { ...profile.observation.continuationGate.clauses, noLowerLow: event.target.checked } } } }))}
                    className="mt-0.5 size-4 rounded border-input accent-primary"
                  />
                  <span><span className="font-medium">No lower-low</span><br /><span className="text-muted-foreground">min low since entry ≥ prior reference</span></span>
                </label>
                <label className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={draftProfile.observation.continuationGate.clauses.healthyVolume}
                    disabled={disabled}
                    onChange={(event) => updateDraft((profile) => ({ ...profile, observation: { ...profile.observation, continuationGate: { ...profile.observation.continuationGate, clauses: { ...profile.observation.continuationGate.clauses, healthyVolume: event.target.checked } } } }))}
                    className="mt-0.5 size-4 rounded border-input accent-primary"
                  />
                  <span><span className="font-medium">Healthy volume</span><br /><span className="text-muted-foreground">since-entry vol ≥ prior baseline</span></span>
                </label>
              </div>
            </div>
          </SettingsGroup>

          <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" disabled={disabled} onClick={handleSaveDraft}>
              <Save className="size-4" />
              {saving ? "Saving…" : "Save Draft"}
            </Button>
            <Button
              type="button"
              disabled={disabled || data.version.status === "ACTIVE"}
              onClick={handleActivateDraft}
            >
              <ShieldCheck className="size-4" />
              {activating
                ? "Activating…"
                : data.version.status === "ARCHIVED"
                  ? "Activate This Version"
                  : "Activate Draft"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function TradingProfileTab() {
  const [listLoading, setListLoading] = React.useState(true);
  const [listData, setListData] = React.useState<TradingProfileVersionsResponse | null>(null);
  const [selectedVersionId, setSelectedVersionId] = React.useState<string | null>(null);
  const [listReloadToken, setListReloadToken] = React.useState(0);
  const hasInitiallyLoadedRef = React.useRef(false);

  React.useEffect(() => {
    let cancelled = false;
    if (!hasInitiallyLoadedRef.current) {
      setListLoading(true);
    }

    fetch("/api/v1/engine/profile/versions")
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load trading profile versions");
        if (!cancelled) {
          setListData(body as TradingProfileVersionsResponse);
          hasInitiallyLoadedRef.current = true;
        }
      })
      .catch((error) => {
        if (!cancelled) toast.error(error instanceof Error ? error.message : "Failed to load trading profile versions");
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [listReloadToken]);

  function handleBack() {
    setSelectedVersionId(null);
    setListReloadToken((token) => token + 1);
  }

  async function handleCreateFirstDraft(): Promise<string | null> {
    try {
      const res = await fetch("/api/v1/engine/profile/versions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile: DEFAULT_TRADING_PROFILE }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error ?? "Failed to create trading profile");
        return null;
      }
      const versionId = body.version?.id;
      if (!versionId) {
        toast.error("Trading profile created but no version id was returned");
        return null;
      }
      toast.success("Trading profile draft created");
      setSelectedVersionId(versionId);
      setListReloadToken((token) => token + 1);
      return versionId;
    } catch {
      toast.error("Failed to create trading profile");
      return null;
    }
  }

  if (selectedVersionId === null) {
    return (
      <TradingProfileVersionList
        loading={listLoading}
        data={listData}
        onSelect={(versionId) => setSelectedVersionId(versionId)}
        onCreate={handleCreateFirstDraft}
      />
    );
  }

  return (
    <TradingProfileForm
      key={selectedVersionId}
      initialLoading={true}
      initialData={null}
      initialDraftProfile={null}
      initialDraftVersionId={null}
      selectedVersionId={selectedVersionId}
      onBack={handleBack}
      onChanged={() => setListReloadToken((token) => token + 1)}
    />
  );
}

// ─── Tasks Tab ─────────────────────────────────────────────────────────────────

function TasksTab() {
  const activeAccountId = React.useSyncExternalStore(
    (cb) => {
      window.addEventListener("storage", cb);
      return () => window.removeEventListener("storage", cb);
    },
    () => {
      try {
        const raw = localStorage.getItem("trading-mode");
        return raw
          ? ((JSON.parse(raw) as { state?: { activeAccountId?: string } }).state
              ?.activeAccountId ?? null)
          : null;
      } catch {
        return null;
      }
    },
    () => null,
  );

  if (!activeAccountId) {
    return (
      <p className="text-sm text-muted-foreground py-4">
        Select an account in the top bar to manage its tasks.
      </p>
    );
  }

  return <AccountTasksSettings accountId={activeAccountId} />;
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const [loading, setLoading] = React.useState(true);
  const [profile, setProfile] = React.useState<ProfileData>({
    email: "",
    name: "",
    timezone: "America/New_York",
    currency: "USD",
    autonomousPaperStartTime: "07:30",
  });

  React.useEffect(() => {
    fetch("/api/v1/auth/me")
      .then((r) => r.json())
      .then((data) => {
        if (data.user) {
          setProfile({
            email: data.user.email ?? "",
            name: data.user.name ?? "",
            timezone: data.user.timezone ?? "America/New_York",
            currency: data.user.currency ?? "USD",
            autonomousPaperStartTime: data.user.autonomousPaperStartTime ?? "07:30",
          });
        }
      })
      .catch(() => toast.error("Failed to load profile"))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="h-full min-h-0 w-full space-y-6 overflow-y-auto pb-6 pr-1">
      {/* Page header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground text-sm mt-1">
          Manage your profile and trading account preferences.
        </p>
      </div>

      <Separator />

      <Tabs defaultValue="profile">
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="accounts">Accounts</TabsTrigger>
          <TabsTrigger value="trading-profile">Trading Profile</TabsTrigger>
          <TabsTrigger value="tasks">Tasks</TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="mt-6">
          <ProfileTab
            loading={loading}
            profile={profile}
            setProfile={setProfile}
          />
        </TabsContent>

        <TabsContent value="accounts" className="mt-6">
          <AccountsTab />
        </TabsContent>

        <TabsContent value="trading-profile" className="mt-6">
          <TradingProfileTab />
        </TabsContent>

        <TabsContent value="tasks" className="mt-6">
          <TasksTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
