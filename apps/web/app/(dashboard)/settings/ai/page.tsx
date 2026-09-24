"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CreditCard,
  PlugZap,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

interface AiCredentialStatus {
  provider: "OPENAI";
  connected: boolean;
  isEnabled: boolean;
  model: string | null;
  apiBaseUrl: string;
  lastValidatedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

function getApiErrorMessage(data: unknown, fallback: string): string {
  if (!data || typeof data !== "object") return fallback;

  const payload = data as {
    error?: unknown;
    details?: { fieldErrors?: Record<string, string[] | undefined>; formErrors?: string[] };
  };
  const fieldError = Object.entries(payload.details?.fieldErrors ?? {})
    .flatMap(([field, messages]) => (messages ?? []).map((message) => `${field}: ${message}`))
    .at(0);
  const formError = payload.details?.formErrors?.[0];

  if (fieldError) return fieldError;
  if (formError) return formError;
  if (typeof payload.error === "string") return payload.error;

  return fallback;
}

function formatDateTime(value: string | null): string {
  if (!value) return "Never";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export default function AiSettingsPage() {
  const [status, setStatus] = React.useState<AiCredentialStatus | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [apiKey, setApiKey] = React.useState("");
  const [model, setModel] = React.useState("gpt-4o-mini");
  const [apiBaseUrl, setApiBaseUrl] = React.useState("https://api.openai.com/v1");
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [disconnecting, setDisconnecting] = React.useState(false);

  async function loadStatus() {
    try {
      const response = await fetch("/api/v1/ai/credentials");
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error ?? "Failed to load AI credential status");

      const nextStatus = data.providers.openai as AiCredentialStatus;
      setStatus(nextStatus);
      setModel(nextStatus.model || "gpt-4o-mini");
      setApiBaseUrl(nextStatus.apiBaseUrl || "https://api.openai.com/v1");
    } catch {
      toast.error("Failed to load AI credential status");
    } finally {
      setLoading(false);
    }
  }

  React.useEffect(() => {
    loadStatus();
  }, []);

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();

    const trimmedApiKey = apiKey.trim();
    if (!connected && !trimmedApiKey) {
      toast.error("Enter an OpenAI API key before saving");
      return;
    }

    setSaving(true);
    try {
      const replacingCredential = Boolean(trimmedApiKey);
      const response = await fetch("/api/v1/ai/credentials/openai", {
        method: replacingCredential ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(replacingCredential ? { apiKey: trimmedApiKey } : {}),
          model: replacingCredential ? model.trim() || undefined : model.trim(),
          apiBaseUrl: apiBaseUrl.trim() || undefined,
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        toast.error(getApiErrorMessage(data, "Failed to save OpenAI settings"));
        return;
      }

      setStatus(data.credential);
      setApiKey("");
      toast.success(replacingCredential ? "OpenAI credential saved" : "OpenAI settings saved");
    } catch {
      toast.error("Failed to save OpenAI settings");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    try {
      const response = await fetch("/api/v1/ai/credentials/openai/test", {
        method: "POST",
      });
      const data = await response.json();

      if (!response.ok) {
        toast.error(getApiErrorMessage(data, "OpenAI credential test failed"));
        return;
      }

      setStatus(data.credential);
      toast.success("OpenAI credential verified");
    } catch {
      toast.error("OpenAI credential test failed");
    } finally {
      setTesting(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      const response = await fetch("/api/v1/ai/credentials/openai", {
        method: "DELETE",
      });
      const data = await response.json();

      if (!response.ok) {
        toast.error(getApiErrorMessage(data, "Failed to disconnect OpenAI"));
        return;
      }

      setStatus({
        provider: "OPENAI",
        connected: false,
        isEnabled: false,
        model: null,
        lastValidatedAt: null,
        createdAt: null,
        updatedAt: null,
        apiBaseUrl: "https://api.openai.com/v1",
      });
      setApiBaseUrl("https://api.openai.com/v1");
      setApiKey("");
      toast.success("OpenAI credential disconnected");
    } catch {
      toast.error("Failed to disconnect OpenAI");
    } finally {
      setDisconnecting(false);
    }
  }

  const connected = status?.connected && status.isEnabled;
  let saveButtonLabel = "Save settings";
  if (saving) {
    saveButtonLabel = "Saving...";
  } else if (apiKey.trim()) {
    saveButtonLabel = connected ? "Replace credential" : "Connect API";
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-3 pr-1">
      <div className="max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">AI Settings</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Connect your own OpenAI or OpenAI-compatible API endpoint for stock analysis. Keys are encrypted at rest and never displayed after saving.
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Bot className="size-5" />
                  OpenAI-compatible API
                </CardTitle>
                <CardDescription>
                  Use the official OpenAI API or another OpenAI-compatible hosted endpoint.
                </CardDescription>
              </div>
              {loading ? (
                <Skeleton className="h-6 w-24 rounded-full" />
              ) : connected ? (
                <Badge variant="success" className="w-fit gap-1">
                  <CheckCircle2 className="size-3" />
                  Connected
                </Badge>
              ) : (
                <Badge variant="secondary" className="w-fit">Not connected</Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            {loading ? (
              <div className="space-y-4" aria-label="Loading AI settings" aria-busy="true">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-44" />
              </div>
            ) : (
              <>
                <div className="rounded-md border bg-muted/30 p-4 text-sm">
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">Model</dt>
                      <dd className="font-medium">{status?.model || model || "Default"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Last tested</dt>
                      <dd className="font-medium">{formatDateTime(status?.lastValidatedAt ?? null)}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-muted-foreground">API endpoint</dt>
                      <dd className="break-all font-medium">{status?.apiBaseUrl || apiBaseUrl}</dd>
                    </div>
                  </dl>
                </div>

                <form onSubmit={handleSave} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="openai-api-key">API key</Label>
                    <Input
                      id="openai-api-key"
                      type="password"
                      autoComplete="off"
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      placeholder={connected ? "Enter a new key to replace the saved credential" : "sk-..."}
                      disabled={saving}
                    />
                    <p className="text-xs text-muted-foreground">
                      The saved key cannot be revealed. Paste a new key any time to replace it.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="openai-model">Model</Label>
                    <Input
                      id="openai-model"
                      value={model}
                      onChange={(event) => setModel(event.target.value)}
                      placeholder="gpt-4o-mini"
                      disabled={saving}
                    />
                    <p className="text-xs text-muted-foreground">
                      Save without entering a new API key to update the model. Leave blank to use the app default.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="openai-api-base-url">API endpoint</Label>
                    <Input
                      id="openai-api-base-url"
                      type="url"
                      value={apiBaseUrl}
                      onChange={(event) => setApiBaseUrl(event.target.value)}
                      placeholder="https://api.openai.com/v1"
                      disabled={saving}
                    />
                    <p className="text-xs text-muted-foreground">
                      Use an OpenAI-compatible base URL, for example OpenAI, OpenRouter, 9router, or a local proxy such as http://localhost:20128/v1.
                    </p>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button type="submit" disabled={saving || (!connected && !apiKey.trim())}>
                      <PlugZap className="size-4" />
                      {saveButtonLabel}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!connected || testing}
                      onClick={handleTest}
                    >
                      {testing ? "Testing..." : "Test connection"}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={!connected || disconnecting}
                      onClick={handleDisconnect}
                      className="sm:ml-auto"
                    >
                      <Trash2 className="size-4" />
                      {disconnecting ? "Disconnecting..." : "Disconnect"}
                    </Button>
                  </div>
                </form>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <CreditCard className="size-5" />
                  ChatGPT Subscription
                </CardTitle>
                <CardDescription>
                  ChatGPT Plus or Pro cannot be connected for embedded app API calls.
                </CardDescription>
              </div>
              <Badge variant="secondary" className="w-fit">Unavailable</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              This app runs analysis from its backend, so OpenAI requires API access through an API key with separate API billing. A ChatGPT Plus or Pro subscription does not provide OAuth access for third-party apps to spend subscription quota.
            </p>
            <p>
              If you want a ChatGPT-native workflow later, the supported direction is a Custom GPT / ChatGPT Action where ChatGPT calls this app, not this app using your ChatGPT subscription.
            </p>
            <Button type="button" variant="outline" disabled>
              Connect ChatGPT subscription
            </Button>
          </CardContent>
        </Card>

        <Card className="border-yellow-500/30 bg-yellow-500/5">
          <CardContent className="flex gap-3 p-4 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-yellow-700 dark:text-yellow-400" />
            <p className="text-muted-foreground">
              AI analysis is educational and may be wrong. Do not treat it as financial advice, and never share API keys in prompts or support messages.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
