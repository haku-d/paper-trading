"use client";

import * as React from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { Skeleton } from "@/components/ui/skeleton";
import { TIMEZONES, CURRENCIES } from "@/lib/validations/auth";
import { AlertTriangle, RotateCcw, Save, KeyRound } from "lucide-react";
import Link from "next/link";

// ─── Types ─────────────────────────────────────────────────────────────────

interface ProfileData {
  email: string;
  name: string;
  timezone: string;
  currency: string;
}

interface SandboxSettings {
  id: string;
  name: string;
  slippageBps: number;
  initialBalance: number;
  cashBalance: number;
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
                    value={profile.timezone}
                    onValueChange={(v) =>
                      setProfile((p) => ({ ...p, timezone: v }))
                    }
                    disabled={savingProfile}
                  >
                    <SelectTrigger id="timezone">
                      <SelectValue placeholder="Select timezone" />
                    </SelectTrigger>
                    <SelectContent>
                      {TIMEZONES.map((tz) => (
                        <SelectItem key={tz.value} value={tz.value}>
                          {tz.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Currency */}
                <div className="space-y-2">
                  <Label htmlFor="currency">Display Currency</Label>
                  <Select
                    value={profile.currency}
                    onValueChange={(v) =>
                      setProfile((p) => ({ ...p, currency: v }))
                    }
                    disabled={savingProfile}
                  >
                    <SelectTrigger id="currency">
                      <SelectValue placeholder="Select currency" />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((c) => (
                        <SelectItem key={c.value} value={c.value}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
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

function SandboxTab({
  loading,
  sandbox,
  setSandbox,
}: {
  loading: boolean;
  sandbox: SandboxSettings | null;
  setSandbox: React.Dispatch<React.SetStateAction<SandboxSettings | null>>;
}) {
  const [form, setForm] = React.useState({
    name: "",
    initialBalance: "",
    slippageBps: "",
  });
  const [saving, setSaving] = React.useState(false);
  const [resetDialogOpen, setResetDialogOpen] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [confirmText, setConfirmText] = React.useState("");

  // Sync form from loaded sandbox data
  React.useEffect(() => {
    if (sandbox) {
      setForm({
        name: sandbox.name,
        initialBalance: String(sandbox.initialBalance),
        slippageBps: String(sandbox.slippageBps),
      });
    }
  }, [sandbox]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    const slippageBps = Number(form.slippageBps);
    const initialBalance = Number(form.initialBalance);

    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 500) {
      toast.error("Slippage must be an integer between 0 and 500 bps");
      return;
    }
    if (initialBalance < 1000 || initialBalance > 10_000_000) {
      toast.error("Initial balance must be between $1,000 and $10,000,000");
      return;
    }
    if (!form.name.trim()) {
      toast.error("Account name cannot be empty");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/v1/accounts/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.trim(),
          initialBalance,
          slippageBps,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Failed to save settings");
        return;
      }
      setSandbox(data.settings);
      toast.success("Sandbox settings saved");
    } catch {
      toast.error("Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    setResetting(true);
    try {
      const res = await fetch("/api/v1/accounts/sandbox/reset", {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Reset failed");
        return;
      }
      // Update the displayed cash balance
      setSandbox((prev) =>
        prev ? { ...prev, cashBalance: data.cashBalance } : prev,
      );
      setResetDialogOpen(false);
      setConfirmText("");
      toast.success(
        `Sandbox reset — cash restored to $${data.cashBalance.toLocaleString()}`,
      );
    } catch {
      toast.error("Reset failed");
    } finally {
      setResetting(false);
    }
  }

  const fmtUSD = (v: number) =>
    v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

  return (
    <div className="space-y-6">
      {/* ── Account settings ─────────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle>Account Settings</CardTitle>
          <CardDescription>
            Configure the name, starting balance, and fill simulation for your
            sandbox account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading || !sandbox ? (
            <div className="grid gap-5 sm:grid-cols-2">
              <FieldSkeleton />
              <FieldSkeleton />
              <FieldSkeleton />
            </div>
          ) : (
            <form onSubmit={handleSaveSettings} className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-2">
                {/* Account name */}
                <div className="space-y-2">
                  <Label htmlFor="account-name">Account Name</Label>
                  <Input
                    id="account-name"
                    placeholder="Paper Account"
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
                    value={fmtUSD(sandbox.cashBalance)}
                    disabled
                    className="bg-muted/50 font-mono"
                  />
                  <p className="text-xs text-muted-foreground">
                    Live balance — changes with trades.
                  </p>
                </div>

                {/* Initial balance */}
                <div className="space-y-2">
                  <Label htmlFor="initial-balance">
                    Initial Balance (USD)
                  </Label>
                  <Input
                    id="initial-balance"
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
                    Cash amount restored when you reset the account.
                  </p>
                </div>

                {/* Slippage */}
                <div className="space-y-2">
                  <Label htmlFor="slippage">
                    Simulated Slippage (basis points)
                  </Label>
                  <Input
                    id="slippage"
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
              </div>

              <div className="flex justify-end pt-1">
                <Button type="submit" disabled={saving}>
                  <Save className="size-4" />
                  {saving ? "Saving…" : "Save Settings"}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* ── Danger zone ──────────────────────────────────────────────────── */}
      <Card className="border-destructive/40">
        <CardHeader>
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-destructive" />
            <CardTitle className="text-destructive">Danger Zone</CardTitle>
          </div>
          <CardDescription>
            Irreversible actions that affect your sandbox account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
            <div>
              <p className="text-sm font-medium">Reset Sandbox Account</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Permanently deletes all positions, orders, and transactions, then
                restores cash to the configured initial balance.
              </p>
            </div>
            <Button
              variant="destructive"
              size="sm"
              className="shrink-0"
              onClick={() => setResetDialogOpen(true)}
              disabled={loading || !sandbox}
            >
              <RotateCcw className="size-4" />
              Reset
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ── Reset confirmation dialog ─────────────────────────────────────── */}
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
              Reset Sandbox Account?
            </DialogTitle>
            <DialogDescription className="pt-1">
              This will permanently delete all positions, orders, fills, and
              transactions in your sandbox account. Your cash will be restored
              to{" "}
              <strong>
                {sandbox
                  ? fmtUSD(Number(form.initialBalance) || sandbox.initialBalance)
                  : "the initial balance"}
              </strong>
              .{" "}
              <span className="font-semibold text-foreground">
                This cannot be undone.
              </span>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            <Label htmlFor="confirm-reset" className="text-sm">
              Type <span className="font-mono font-semibold">RESET</span> to
              confirm
            </Label>
            <Input
              id="confirm-reset"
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
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const [loading, setLoading] = React.useState(true);
  const [profile, setProfile] = React.useState<ProfileData>({
    email: "",
    name: "",
    timezone: "America/New_York",
    currency: "USD",
  });
  const [sandbox, setSandbox] = React.useState<SandboxSettings | null>(null);

  React.useEffect(() => {
    async function fetchData() {
      try {
        const [profileRes, settingsRes] = await Promise.all([
          fetch("/api/v1/auth/me"),
          fetch("/api/v1/accounts/settings"),
        ]);
        const profileData = await profileRes.json();
        const settingsData = await settingsRes.json();

        if (profileData.user) {
          setProfile({
            email: profileData.user.email ?? "",
            name: profileData.user.name ?? "",
            timezone: profileData.user.timezone ?? "America/New_York",
            currency: profileData.user.currency ?? "USD",
          });
        }
        if (settingsData.settings) {
          setSandbox(settingsData.settings as SandboxSettings);
        }
      } catch {
        toast.error("Failed to load settings");
      } finally {
        setLoading(false);
      }
    }
    fetchData();
  }, []);

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Page header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted-foreground text-sm mt-1">
          Manage your profile and sandbox account preferences.
        </p>
      </div>

      <Separator />

      <Tabs defaultValue="profile">
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="sandbox">Sandbox Account</TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="mt-6">
          <ProfileTab
            loading={loading}
            profile={profile}
            setProfile={setProfile}
          />
        </TabsContent>

        <TabsContent value="sandbox" className="mt-6">
          <SandboxTab
            loading={loading}
            sandbox={sandbox}
            setSandbox={setSandbox}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
